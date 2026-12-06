// MySmartGate — ESP32 + CC1101 gate controller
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
//   - Holding BOOT (GPIO 0) for 5 s at any time wipes NVS and reboots into setup mode.
//
// Everything runs from loop() without blocking waits, except short HTTPS calls and the RF burst.

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include <ELECHOUSE_CC1101_SRC_DRV.h>
#include <RCSwitch.h>
#include <time.h>

#include "config.h"
#include "device_store.h"
#include "setup_portal.h"

#if __has_include("rf_config.h")
#include "rf_config.h"
#else
#error "Missing include/rf_config.h: copy include/rf_config.example.h to include/rf_config.h and set your remote's code."
#endif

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
static RCSwitch rf;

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

static bool rfReady = false;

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

static void blink(uint8_t times, uint16_t ms = 60) {
  for (uint8_t i = 0; i < times; i++) {
    digitalWrite(PIN_STATUS_LED, HIGH);
    delay(ms);
    digitalWrite(PIN_STATUS_LED, LOW);
    if (i + 1 < times) delay(ms);
  }
}

// ---------------------------------------------------------------------------------------------
// RF (CC1101 + RCSwitch)
// ---------------------------------------------------------------------------------------------

static void rfSetup() {
  ELECHOUSE_cc1101.setSpiPin(PIN_CC1101_SCK, PIN_CC1101_MISO, PIN_CC1101_MOSI, PIN_CC1101_CSN);
  if (!ELECHOUSE_cc1101.getCC1101()) {
    Serial.println("[rf] CC1101 not detected - check wiring/3V3. RF disabled.");
    rfReady = false;
    return;
  }
  ELECHOUSE_cc1101.Init();
  ELECHOUSE_cc1101.setCCMode(0);        // asynchronous serial mode: GDO0 drives the carrier
  ELECHOUSE_cc1101.setModulation(2);    // ASK/OOK
  ELECHOUSE_cc1101.setMHZ(RF_FREQUENCY);
  ELECHOUSE_cc1101.setPA(CC1101_TX_POWER);
  ELECHOUSE_cc1101.setSidle();

  rf.enableTransmit(PIN_CC1101_GDO0);
  rf.setProtocol(RF_PROTOCOL);
  rf.setPulseLength(RF_PULSE_US);
  rf.setRepeatTransmit(RF_REPEAT);
  rfReady = true;
  Serial.printf("[rf] CC1101 ready at %.2f MHz\n", (double)RF_FREQUENCY);
}

// One momentary OPEN burst. The gate closes by its own timer.
static void rfPulseOpen() {
  if (!rfReady) {
    Serial.println("[rf] not ready - skipping pulse");
    return;
  }
  digitalWrite(PIN_STATUS_LED, HIGH);
  ELECHOUSE_cc1101.SetTx();
  rf.send(RF_CODE, RF_BITS);
  ELECHOUSE_cc1101.setSidle();
  digitalWrite(PIN_STATUS_LED, LOW);
  Serial.println("[rf] OPEN pulse sent");
}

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

  String result = claimEvent(req.eventId);
  Serial.printf("[open] claim -> %s\n", result.isEmpty() ? "(error)" : result.c_str());
  if (result == "executed") {
    rfPulseOpen();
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
  meta["rf"] = rfReady;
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
    if (strcmp(bEvent, "open_request") != 0) return;
    JsonVariant p = payload["payload"];
    const char *gateId = p["gate_id"] | "";
    if (cfg.gateId != gateId) return;
    enqueueOpenRequest(String(p["event_id"] | ""), String(p["created_at"] | ""));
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

  rfSetup();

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
  delay(1);  // yield to the Wi-Fi stack
}
