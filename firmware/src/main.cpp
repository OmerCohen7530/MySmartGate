// MySmartGate — ESP32 + FS1000A / MX-RM-5V (433 MHz) gate controller
//
// No credentials are compiled in. Boot:
//   - NVS has no Wi-Fi/gate credentials -> setup mode: open AP "MySmartGate-Setup" + captive portal
//     (setup_portal.cpp). The owner enters Wi-Fi, the 6-digit pairing code from the app and the server
//     URL; the device pairs via POST /api/device/pair, stores everything in NVS and reboots.
//   - Otherwise normal mode (see /CLAUDE.md):
//       1. Wi-Fi with backoff reconnect (no Wi-Fi within 20 s of boot -> setup portal), NTP.
//       2. device_boot_checkin RPC once per boot (gates.last_seen_at). No periodic heartbeat rows.
//       3. One WSS connection to Supabase Realtime (Phoenix protocol vsn 1.0.0):
//            realtime:gate-presence:<gate_id> -> Presence, key "device" => dashboard "Online"
//            realtime:gate-device:<gate_id>   -> Broadcast "open_request" from a DB trigger
//       4. On open_request: local freshness check -> claim via device_claim_event RPC (checks the
//          device secret, status and age on DB time) -> pulse RF only if the claim says "executed".
//       5. On learn_rf_start: claim the learn session (device_claim_rf_learn), listen on the receiver
//          for up to 30 s, store the code in NVS, report via device_finish_rf_learn and broadcast
//          learn_rf_result. Without a learned code the device still goes online (learn from the app).
//   - Holding BOOT (GPIO 0) for 5 s at any time wipes NVS and reboots into setup mode.
//
// Everything runs from loop() without blocking waits, except short HTTPS calls and the RF burst.

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include <time.h>

#include "config.h"
#include "device_store.h"
#include "setup_portal.h"

#include "rf.h"

#ifndef FIRMWARE_VERSION
#define FIRMWARE_VERSION "dev"
#endif

// ---------------------------------------------------------------------------------------------
// Globals
// ---------------------------------------------------------------------------------------------

static DeviceConfig cfg;          // loaded from NVS in setup()
static bool setupMode = false;
static String supabaseHost;

static WebSocketsClient ws;

static String PRESENCE_TOPIC;
static String DEVICE_TOPIC;

struct Channel {
  const String *topic;
  bool presence;           // track presence after joining
  bool joined;
  String joinRef;          // ref of the pending phx_join
  unsigned long lastJoinAttempt;
};
static Channel channels[] = {
  {&PRESENCE_TOPIC, true, false, "", 0},
  {&DEVICE_TOPIC, false, false, "", 0},
};

static bool wsStarted = false;
static bool wsConnected = false;
static uint32_t phxRef = 0;
static unsigned long lastHeartbeatSent = 0;
static String pendingHeartbeatRef;
static uint8_t missedHeartbeats = 0;

// Remote learning requested over Realtime (session id), handled from loop().
static String pendingLearnSession;
static String activeLearnSession;
static unsigned long learnUntil = 0;

// Small queue between the WebSocket callback and loop(), plus de-duplication of recent ids.
struct OpenRequest {
  String eventId;
  String createdAt;
};
static OpenRequest queue[4];
static uint8_t qHead = 0, qLen = 0;
static String recentIds[8];
static uint8_t recentPos = 0;

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

static bool isJwt(const String &key) { return key.startsWith("eyJ"); }

static bool timeSynced() { return time(nullptr) > 1700000000; }  // after Nov 2023

// Parse Postgres ISO-8601 ("2026-12-05T13:03:22.123456+00:00") to UTC epoch seconds. 0 on failure.
static time_t parseIsoUtc(const String &iso) {
  int Y, M, D, h, m, s;
  if (sscanf(iso.c_str(), "%d-%d-%dT%d:%d:%d", &Y, &M, &D, &h, &m, &s) != 6) return 0;
  struct tm t = {};
  t.tm_year = Y - 1900;
  t.tm_mon = M - 1;
  t.tm_mday = D;
  t.tm_hour = h;
  t.tm_min = m;
  t.tm_sec = s;
  time_t epoch = mktime(&t);  // TZ is UTC (configTime with 0 offsets)

  // Apply an explicit offset if present (Supabase returns +00:00, but be safe).
  int tzPos = iso.lastIndexOf('+');
  int minusPos = iso.lastIndexOf('-');
  if (minusPos > 9 && minusPos > tzPos) tzPos = minusPos;  // ignore the date's dashes
  if (tzPos > 18) {
    int oh = 0, om = 0;
    if (sscanf(iso.c_str() + tzPos + 1, "%d:%d", &oh, &om) >= 1) {
      long off = oh * 3600L + om * 60L;
      epoch += (iso[tzPos] == '+') ? -off : off;
    }
  }
  return epoch;
}

// After an OPEN burst the blue LED (D2, GPIO 2) stays lit for 2 s, so the bench shows that the
// controller really transmitted. Non-blocking: ledTick() switches it off.
static unsigned long openLedUntil = 0;

static void ledTick() {
  if (openLedUntil && (long)(millis() - openLedUntil) >= 0) {
    openLedUntil = 0;
    if (!Rf::learning()) digitalWrite(PIN_STATUS_LED, LOW);
  }
}

static void blink(uint8_t times, uint16_t ms = 60) {
  for (uint8_t i = 0; i < times; i++) {
    digitalWrite(PIN_STATUS_LED, HIGH);
    delay(ms);
    digitalWrite(PIN_STATUS_LED, LOW);
    if (i + 1 < times) delay(ms);
  }
}

// ---------------------------------------------------------------------------------------------
// RF: see rf.cpp (FS1000A TX on GPIO 26, MX-RM-5V RX on GPIO 27, RCSwitch)
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Supabase RPC: claim the event (pending -> executed) before pulsing
// ---------------------------------------------------------------------------------------------

// POST /rest/v1/rpc/<fn>. Returns the HTTP status (or <0 on transport error); `resp` gets the body.
static int callRpc(const char *fn, JsonDocument &body, String &resp) {
  WiFiClientSecure tls;
#ifdef SUPABASE_ROOT_CA
  tls.setCACert(SUPABASE_ROOT_CA);
#else
  tls.setInsecure();
#endif
  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setConnectTimeout(HTTP_TIMEOUT_MS);

  String url = String("https://") + supabaseHost + "/rest/v1/rpc/" + fn;
  if (!http.begin(tls, url)) {
    Serial.println("[rpc] begin failed");
    return -1;
  }
  http.addHeader("Content-Type", "application/json");
  http.addHeader("apikey", cfg.supabaseAnonKey);
  if (isJwt(cfg.supabaseAnonKey)) http.addHeader("Authorization", String("Bearer ") + cfg.supabaseAnonKey);

  String payload;
  serializeJson(body, payload);
  int code = http.POST(payload);
  resp = http.getString();
  http.end();
  resp.trim();
  if (resp.startsWith("\"") && resp.endsWith("\"")) resp = resp.substring(1, resp.length() - 1);
  return code;
}

// Returns the RPC's text result: "executed", "expired", "already_executed", "not_found", or "" on error.
static String claimEvent(const String &eventId) {
  JsonDocument body;
  body["p_gate_id"] = cfg.gateId;
  body["p_device_secret"] = cfg.deviceSecret;
  body["p_event_id"] = eventId;
  String resp;
  int code = callRpc("device_claim_event", body, resp);
  if (code != 200) {
    // Never log the request body: it contains the device secret.
    Serial.printf("[rpc] claim HTTP %d: %s\n", code, resp.c_str());
    return "";
  }
  return resp;
}

// Once per boot: stamps gates.last_seen_at. Retried while the API is unreachable.
static bool checkinDone = false;
static unsigned long lastCheckinAttempt = 0;

static void bootCheckinTick() {
  if (checkinDone || WiFi.status() != WL_CONNECTED) return;
  if (lastCheckinAttempt && millis() - lastCheckinAttempt < CHECKIN_RETRY_MS) return;
  lastCheckinAttempt = millis();

  JsonDocument body;
  body["p_gate_id"] = cfg.gateId;
  body["p_device_secret"] = cfg.deviceSecret;
  body["p_has_rf"] = cfg.hasRf();
  if (cfg.hasRf()) {
    body["p_rf_bits"] = cfg.rfBits;
    body["p_rf_protocol"] = cfg.rfProtocol;
  }
  String resp;
  int code = callRpc("device_boot_checkin", body, resp);
  if (code == 200) {
    checkinDone = true;
    Serial.println("[checkin] ok");
  } else if (code == 401 || code == 403) {
    checkinDone = true;  // do not hammer: this device was replaced or unpaired
    Serial.println("[checkin] credentials rejected - this device is no longer paired. Hold BOOT 5 s to set it up again.");
    blink(5, 150);
  } else {
    Serial.printf("[checkin] HTTP %d - retrying in %lus\n", code, CHECKIN_RETRY_MS / 1000);
  }
}

// ---------------------------------------------------------------------------------------------
// Open-request queue
// ---------------------------------------------------------------------------------------------

static bool seenRecently(const String &id) {
  for (auto &r : recentIds)
    if (r == id) return true;
  return false;
}

static void enqueueOpenRequest(const String &eventId, const String &createdAt) {
  if (eventId.isEmpty() || seenRecently(eventId)) return;
  recentIds[recentPos] = eventId;
  recentPos = (recentPos + 1) % (sizeof(recentIds) / sizeof(recentIds[0]));
  if (qLen == sizeof(queue) / sizeof(queue[0])) {
    Serial.println("[queue] full - dropping request");
    return;
  }
  queue[(qHead + qLen) % 4] = {eventId, createdAt};
  qLen++;
}

static void processQueue() {
  if (qLen == 0) return;
  OpenRequest req = queue[qHead];
  qHead = (qHead + 1) % 4;
  qLen--;

  Serial.printf("[open] request %s (created %s)\n", req.eventId.c_str(), req.createdAt.c_str());

  // Local freshness check (authoritative check is on DB time inside the RPC).
  if (timeSynced()) {
    time_t created = parseIsoUtc(req.createdAt);
    long age = created ? (long)(time(nullptr) - created) : 0;
    if (created && age > EVENT_MAX_AGE_S) {
      Serial.printf("[open] stale by %lds - ignoring\n", age);
      return;
    }
  }

  // Without a learned code there is nothing to send: leave the event unclaimed (the app times out
  // and shows "Learn remote") instead of reporting an opening that did not happen.
  if (!cfg.hasRf()) {
    Serial.println("[open] no remote learned yet - learn it from the app (Gate settings)");
    blink(2, 200);
    return;
  }

  String result = claimEvent(req.eventId);
  Serial.printf("[open] claim -> %s\n", result.isEmpty() ? "(error)" : result.c_str());
  if (result == "executed") {
    if (Rf::sendOpen(cfg)) {
      digitalWrite(PIN_STATUS_LED, HIGH);
      openLedUntil = millis() + 2000;
    }
  } else {
    blink(3);
  }
}

// ---------------------------------------------------------------------------------------------
// Phoenix / Supabase Realtime
// ---------------------------------------------------------------------------------------------

static String nextRef() { return String(++phxRef); }

static void phxSend(const String &topic, const char *event, JsonDocument &payload, const String &ref) {
  JsonDocument msg;
  msg["topic"] = topic;
  msg["event"] = event;
  msg["payload"] = payload;
  msg["ref"] = ref;
  String out;
  serializeJson(msg, out);
  ws.sendTXT(out);
}

static void joinChannel(Channel &ch) {
  JsonDocument payload;
  JsonObject config = payload["config"].to<JsonObject>();
  config["broadcast"]["self"] = false;
  config["broadcast"]["ack"] = false;
  config["presence"]["key"] = ch.presence ? "device" : "";
  config["presence"]["enabled"] = ch.presence;
  config["postgres_changes"].to<JsonArray>();
  config["private"] = false;
  if (isJwt(cfg.supabaseAnonKey)) payload["access_token"] = cfg.supabaseAnonKey;

  ch.joinRef = nextRef();
  ch.lastJoinAttempt = millis();
  phxSend(*ch.topic, "phx_join", payload, ch.joinRef);
  Serial.printf("[rt] joining %s\n", ch.topic->c_str());
}

static void trackPresence(Channel &ch) {
  JsonDocument payload;
  payload["type"] = "presence";
  payload["event"] = "track";
  JsonObject meta = payload["payload"].to<JsonObject>();
  meta["status"] = "online";
  meta["fw"] = FIRMWARE_VERSION;
  meta["rf"] = cfg.hasRf();
  meta["rssi"] = WiFi.RSSI();
  phxSend(*ch.topic, "presence", payload, nextRef());
  Serial.println("[rt] presence tracked: online");
}

static void sendHeartbeat() {
  JsonDocument payload;
  payload.to<JsonObject>();
  pendingHeartbeatRef = nextRef();
  phxSend("phoenix", "heartbeat", payload, pendingHeartbeatRef);
  lastHeartbeatSent = millis();
}

static Channel *findChannel(const char *topic) {
  for (auto &ch : channels)
    if (*ch.topic == topic) return &ch;
  return nullptr;
}

static void handleMessage(const uint8_t *data, size_t len) {
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, data, len);
  if (err) {
    Serial.printf("[rt] bad JSON: %s\n", err.c_str());
    return;
  }
  const char *topic = doc["topic"] | "";
  const char *event = doc["event"] | "";
  JsonVariant payload = doc["payload"];

  if (strcmp(event, "phx_reply") == 0) {
    const char *ref = doc["ref"] | "";
    const char *status = payload["status"] | "";

    if (strcmp(topic, "phoenix") == 0) {
      if (pendingHeartbeatRef == ref) {
        pendingHeartbeatRef = "";
        missedHeartbeats = 0;
      }
      return;
    }
    Channel *ch = findChannel(topic);
    if (ch && ch->joinRef == ref) {
      if (strcmp(status, "ok") == 0) {
        ch->joined = true;
        Serial.printf("[rt] joined %s\n", topic);
        if (ch->presence) trackPresence(*ch);
      } else {
        String reason;
        serializeJson(payload["response"], reason);
        Serial.printf("[rt] join %s failed: %s\n", topic, reason.c_str());
        ch->joined = false;  // retried by realtimeTick()
      }
    }
    return;
  }

  if (strcmp(event, "phx_error") == 0 || strcmp(event, "phx_close") == 0) {
    Channel *ch = findChannel(topic);
    if (ch) {
      ch->joined = false;
      Serial.printf("[rt] %s on %s - will rejoin\n", event, topic);
    }
    return;
  }

  if (strcmp(event, "broadcast") == 0 && DEVICE_TOPIC == topic) {
    const char *bEvent = payload["event"] | "";
    JsonVariant p = payload["payload"];
    const char *gateId = p["gate_id"] | "";
    if (cfg.gateId != gateId) return;
    if (strcmp(bEvent, "open_request") == 0) {
      enqueueOpenRequest(String(p["event_id"] | ""), String(p["created_at"] | ""));
    } else if (strcmp(bEvent, "learn_rf_start") == 0) {
      pendingLearnSession = String(p["session_id"] | "");  // claimed and started from loop()
    }
    return;
  }

  if (strcmp(event, "system") == 0) {
    const char *msg = payload["message"] | "";
    if (*msg) Serial.printf("[rt] system: %s\n", msg);
  }
  // presence_state / presence_diff are ignored: the device only announces itself.
}

static void onWsEvent(WStype_t type, uint8_t *payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      Serial.println("[rt] connected");
      wsConnected = true;
      missedHeartbeats = 0;
      pendingHeartbeatRef = "";
      lastHeartbeatSent = millis();
      for (auto &ch : channels) {
        ch.joined = false;
        joinChannel(ch);
      }
      break;
    case WStype_DISCONNECTED:
      if (wsConnected) Serial.println("[rt] disconnected");
      wsConnected = false;
      for (auto &ch : channels) ch.joined = false;
      break;
    case WStype_TEXT:
      handleMessage(payload, length);
      break;
    case WStype_ERROR:
      Serial.println("[rt] websocket error");
      break;
    default:
      break;
  }
}

static void realtimeStart() {
  String path = String("/realtime/v1/websocket?apikey=") + cfg.supabaseAnonKey + "&vsn=1.0.0";
#ifdef SUPABASE_ROOT_CA
  ws.beginSslWithCA(supabaseHost.c_str(), 443, path.c_str(), SUPABASE_ROOT_CA);
#else
  ws.beginSSL(supabaseHost.c_str(), 443, path.c_str());  // encrypted, certificate not verified
#endif
  ws.onEvent(onWsEvent);
  ws.setReconnectInterval(WS_RECONNECT_MS);
  ws.enableHeartbeat(15000, 5000, 2);  // WebSocket-level ping/pong, separate from Phoenix heartbeats
  wsStarted = true;
  Serial.println("[rt] starting");
}

static void realtimeTick() {
  if (!wsConnected) return;
  unsigned long now = millis();

  if (now - lastHeartbeatSent >= PHOENIX_HEARTBEAT_MS) {
    if (pendingHeartbeatRef.length() && ++missedHeartbeats >= PHOENIX_MISSED_HEARTBEATS) {
      Serial.println("[rt] heartbeats unanswered - reconnecting");
      ws.disconnect();  // the library reconnects after WS_RECONNECT_MS
      return;
    }
    sendHeartbeat();
  }

  for (auto &ch : channels) {
    if (!ch.joined && now - ch.lastJoinAttempt >= CHANNEL_REJOIN_MS) joinChannel(ch);
  }
}

// ---------------------------------------------------------------------------------------------
// Remote learning (learn_rf_start -> claim -> listen <= 30 s -> NVS -> report + learn_rf_result)
// ---------------------------------------------------------------------------------------------

static void broadcastLearnResult(const String &sessionId, const char *status, const RfCapture *cap) {
  JsonDocument payload;
  payload["type"] = "broadcast";
  payload["event"] = "learn_rf_result";
  JsonObject p = payload["payload"].to<JsonObject>();
  p["session_id"] = sessionId;
  p["gate_id"] = cfg.gateId;
  p["status"] = status;
  if (cap) {
    // The full code is a replayable credential: the public channel only gets a hint.
    p["rf_code_hint"] = Rf::codeHint(cap->code);
    p["rf_bits"] = cap->bits;
    p["rf_protocol"] = cap->protocol;
  }
  if (wsConnected) phxSend(DEVICE_TOPIC, "broadcast", payload, nextRef());
}

static void finishLearn(const char *status, const RfCapture *cap) {
  Rf::stopLearn();
  JsonDocument body;
  body["p_gate_id"] = cfg.gateId;
  body["p_device_secret"] = cfg.deviceSecret;
  body["p_session_id"] = activeLearnSession;
  body["p_status"] = status;
  if (cap) {
    body["p_rf_bits"] = cap->bits;
    body["p_rf_protocol"] = cap->protocol;
    body["p_rf_code_hint"] = Rf::codeHint(cap->code);
  }
  String resp;
  int code = callRpc("device_finish_rf_learn", body, resp);
  Serial.printf("[learn] %s reported (HTTP %d %s)\n", status, code, resp.c_str());
  broadcastLearnResult(activeLearnSession, status, cap);
  activeLearnSession = "";
}

static void learnTick() {
  // A new request: claim it first, so only a session the server created can start learning.
  if (pendingLearnSession.length() && !Rf::learning()) {
    String sessionId = pendingLearnSession;
    pendingLearnSession = "";
    JsonDocument body;
    body["p_gate_id"] = cfg.gateId;
    body["p_device_secret"] = cfg.deviceSecret;
    body["p_session_id"] = sessionId;
    String resp;
    int code = callRpc("device_claim_rf_learn", body, resp);
    Serial.printf("[learn] claim %s -> HTTP %d %s\n", sessionId.c_str(), code, resp.c_str());
    if (code != 200 || resp != "listening") return;
    activeLearnSession = sessionId;
    learnUntil = millis() + RF_LEARN_TIMEOUT_MS;
    Rf::startLearn();
    return;
  }
  if (!Rf::learning()) return;

  digitalWrite(PIN_STATUS_LED, (millis() / 150) % 2);  // fast blink while listening
  RfCapture cap;
  if (Rf::pollLearn(cap)) {
    digitalWrite(PIN_STATUS_LED, LOW);
    cfg.rfCode = cap.code;
    cfg.rfBits = cap.bits;
    cfg.rfProtocol = cap.protocol;
    cfg.rfPulseUs = cap.pulseUs;
    bool saved = DeviceStore::saveRf(cfg);
    Serial.printf("[learn] captured %s, %u bits, protocol %u, %u us (%s)\n", Rf::codeHint(cap.code).c_str(), cap.bits,
                  cap.protocol, cap.pulseUs, saved ? "saved" : "NVS SAVE FAILED");
    finishLearn("captured", &cap);
  } else if ((long)(millis() - learnUntil) >= 0) {
    digitalWrite(PIN_STATUS_LED, LOW);
    Serial.println("[learn] no signal within 30 s");
    finishLearn("timeout", nullptr);
  }
}

// ---------------------------------------------------------------------------------------------
// Wi-Fi
// ---------------------------------------------------------------------------------------------

static unsigned long wifiLastAttempt = 0;
static unsigned long wifiBackoff = WIFI_BACKOFF_MIN_MS;
static unsigned long wifiDownSince = 0;
static bool wifiWasConnected = false;
static bool wifiEverConnected = false;
static unsigned long bootMs = 0;

static void enterSetupMode(const String &reason) {
  if (wsStarted) ws.disconnect();
  setupMode = true;
  SetupPortal::begin(cfg, reason);
}

static void wifiTick() {
  unsigned long now = millis();
  bool up = WiFi.status() == WL_CONNECTED;

  if (up) {
    if (!wifiWasConnected) {
      wifiWasConnected = true;
      wifiEverConnected = true;
      wifiBackoff = WIFI_BACKOFF_MIN_MS;
      Serial.printf("[wifi] connected %s RSSI %d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
      configTime(0, 0, "pool.ntp.org", "time.google.com");  // UTC
      if (!wsStarted) realtimeStart();
    }
    wifiDownSince = 0;
    return;
  }

  if (wifiWasConnected) {
    wifiWasConnected = false;
    Serial.println("[wifi] lost connection");
  }
  if (!wifiEverConnected && now - bootMs > WIFI_CONNECT_TIMEOUT_MS) {
    enterSetupMode("Could not connect to \"" + cfg.wifiSsid + "\". Check the Wi-Fi, or enter new details.");
    return;
  }
  if (!wifiDownSince) wifiDownSince = now;
  if (now - wifiDownSince > WIFI_RESTART_AFTER_MS) {
    Serial.println("[wifi] down too long - restarting");
    delay(100);
    ESP.restart();
  }
  if (now - wifiLastAttempt >= wifiBackoff) {
    wifiLastAttempt = now;
    Serial.printf("[wifi] connecting to %s (next retry in %lus)\n", cfg.wifiSsid.c_str(), wifiBackoff / 1000);
    WiFi.disconnect();
    WiFi.begin(cfg.wifiSsid.c_str(), cfg.wifiPass.c_str());
    wifiBackoff = min(wifiBackoff * 2, (unsigned long)WIFI_BACKOFF_MAX_MS);
  }
}

// ---------------------------------------------------------------------------------------------
// Factory reset: hold BOOT (GPIO 0) for 5 s
// ---------------------------------------------------------------------------------------------

static unsigned long bootPressedSince = 0;

static void factoryResetTick() {
  if (digitalRead(PIN_BOOT_BUTTON) == LOW) {
    if (!bootPressedSince) bootPressedSince = millis();
    if (millis() - bootPressedSince >= FACTORY_RESET_HOLD_MS) {
      Serial.println("[reset] BOOT held - clearing NVS and rebooting into setup mode");
      DeviceStore::clear();
      blink(10, 50);
      ESP.restart();
    }
  } else {
    bootPressedSince = 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Serial bench console (115200, newline-terminated). Lets the radio be tested without a remote:
//   rftest                         receiver activity + TX->RX loopback (FS1000A heard by MX-RM-5V)
//   rftx <code> [bits] [proto] [us] send a code on the FS1000A, e.g. to "press" a remote while learning
//   rfsniff [s]                    print every code the receiver decodes for s seconds (default 10)
//   status                         firmware, mode, Wi-Fi, learned remote (hint only)
// ---------------------------------------------------------------------------------------------

static String consoleLine;

static void runCommand(String line) {
  line.trim();
  if (!line.length()) return;
  int sp = line.indexOf(' ');
  String cmd = sp < 0 ? line : line.substring(0, sp);
  String args = sp < 0 ? "" : line.substring(sp + 1);
  long a[4] = {0, 0, 0, 0};
  int n = 0;
  while (args.length() && n < 4) {
    args.trim();
    int e = args.indexOf(' ');
    a[n++] = (e < 0 ? args : args.substring(0, e)).toInt();
    args = e < 0 ? "" : args.substring(e + 1);
  }

  if (cmd == "rftest") {
    uint32_t edges = Rf::countRxEdges(1000);
    Serial.printf("[test] receiver: %u level changes on GPIO %d in 1 s\n", edges, PIN_RF_RX);
    if (edges == 0) {
      Serial.println("[test]   -> nothing drives GPIO 27: receiver DATA not connected (or no 5 V on the receiver)");
    } else {
      Serial.println("[test]   -> receiver output reaches GPIO 27 (an idle MX-RM-5V outputs constant noise)");
    }
    RfCapture got = {0, 0, 0, 0};
    bool ok = Rf::loopbackTest(got);
    if (ok) {
      Serial.printf("[test] loopback OK: sent test code on GPIO %d, received it back (protocol %u, %u us)\n", PIN_RF_TX,
                    got.protocol, got.pulseUs);
    } else {
      Serial.printf("[test] loopback FAILED: test code sent on GPIO %d was not decoded (last: %lu, %u bits)\n",
                    PIN_RF_TX, (unsigned long)got.code, got.bits);
      Serial.println("[test]   -> check: transmitter VCC/GND powered, ATAD on D26, receiver DATA on D27");
    }
  } else if (cmd == "rftx" && n >= 1) {
    uint16_t bits = n >= 2 ? a[1] : 24, proto = n >= 3 ? a[2] : 1, us = n >= 4 ? a[3] : 350;
    // Short bursts with learnTick() in between, like a held remote: learning needs two decodes in
    // a row and only sees the latest one, which a single blocking 12-frame burst would not give it.
    for (int r = 0; r < RF_REPEAT / 3; r++) {
      Rf::sendRaw((uint32_t)a[0], bits, proto, us, 3);
      if (!setupMode) learnTick();
      delay(20);
    }
    Serial.printf("[test] sent %s (%u bits, protocol %u, %u us) x%d\n", Rf::codeHint((uint32_t)a[0]).c_str(), bits,
                  proto, us, RF_REPEAT);
  } else if (cmd == "rfsniff") {
    uint32_t secs = n >= 1 && a[0] > 0 ? a[0] : 10;
    Serial.printf("[test] listening %u s - press any 433 MHz remote\n", secs);
    bool wasOn = Rf::learning();
    if (!wasOn) Rf::startLearn();
    unsigned long until = millis() + secs * 1000UL;
    int seen = 0;
    while (millis() < until) {
      RfCapture c;
      if (Rf::pollAny(c)) {
        seen++;
        Serial.printf("[test] decoded %s, %u bits, protocol %u, %u us\n", Rf::codeHint(c.code).c_str(), c.bits,
                      c.protocol, c.pulseUs);
      }
      delay(1);
    }
    if (!wasOn) Rf::stopLearn();
    Serial.printf("[test] sniff done: %d frames decoded\n", seen);
  } else if (cmd == "status") {
    Serial.printf("[status] firmware %s, %s, Wi-Fi %s, remote %s\n", FIRMWARE_VERSION,
                  setupMode ? "setup mode" : "normal mode", WiFi.isConnected() ? WiFi.localIP().toString().c_str() : "down",
                  cfg.hasRf() ? (Rf::codeHint(cfg.rfCode) + " (" + String(cfg.rfBits) + " bits)").c_str() : "none");
  } else {
    Serial.println("[console] commands: rftest | rftx <code> [bits] [proto] [us] | rfsniff [s] | status");
  }
}

static void consoleTick() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      if (consoleLine.length()) runCommand(consoleLine);
      consoleLine = "";
    } else if (consoleLine.length() < 80) {
      consoleLine += c;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Arduino entry points
// ---------------------------------------------------------------------------------------------

void setup() {
  Serial.begin(115200);
  delay(200);
  bootMs = millis();
  pinMode(PIN_STATUS_LED, OUTPUT);
  digitalWrite(PIN_STATUS_LED, LOW);
  pinMode(PIN_BOOT_BUTTON, INPUT_PULLUP);

  setenv("TZ", "UTC0", 1);
  tzset();

  cfg = DeviceStore::load();
  Serial.printf("\nMySmartGate firmware %s\n", FIRMWARE_VERSION);

  Rf::begin();

  if (!cfg.isProvisioned()) {
    enterSetupMode(cfg.hasWifi() ? "This controller is not paired with a gate yet." : "");
    return;
  }

  supabaseHost = cfg.supabaseHost();
  PRESENCE_TOPIC = "realtime:gate-presence:" + cfg.gateId;
  DEVICE_TOPIC = "realtime:gate-device:" + cfg.gateId;
  Serial.printf("gate %s via %s\n", cfg.gateId.c_str(), supabaseHost.c_str());

  WiFi.mode(WIFI_STA);
  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(false);  // lower latency for incoming commands
  wifiLastAttempt = millis();
  WiFi.begin(cfg.wifiSsid.c_str(), cfg.wifiPass.c_str());
}

void loop() {
  factoryResetTick();
  consoleTick();
  if (setupMode) {
    SetupPortal::loop();
    delay(1);
    return;
  }
  wifiTick();
  if (setupMode) return;  // wifiTick may have switched to the portal
  bootCheckinTick();
  if (wsStarted) ws.loop();
  realtimeTick();
  processQueue();
  learnTick();
  ledTick();
  delay(1);  // yield to the Wi-Fi stack
}
