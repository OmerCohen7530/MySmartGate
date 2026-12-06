#include "setup_portal.h"

#include <ArduinoJson.h>
#include <DNSServer.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

#include "config.h"

#if __has_include("rf_config.h")
#include "rf_config.h"  // optional API_ROOT_CA
#endif

namespace {

enum class State { Idle, Connecting, Pairing, Done, Error };

DNSServer dns;
WebServer server(80);
const IPAddress AP_IP(192, 168, 4, 1);

DeviceConfig current;  // what NVS holds now (may be empty)
DeviceConfig pending;  // what the form submitted
String pendingCode;
String reasonText;
String networks[20];
int networkCount = 0;

State state = State::Idle;
String message;
unsigned long stateSince = 0;
unsigned long lastActivity = 0;

void setState(State s, const String &msg) {
  state = s;
  message = msg;
  stateSince = millis();
  Serial.printf("[setup] %s\n", msg.c_str());
}

String esc(const String &in) {
  String out;
  out.reserve(in.length() + 8);
  for (char c : in) {
    switch (c) {
      case '&': out += F("&amp;"); break;
      case '<': out += F("&lt;"); break;
      case '>': out += F("&gt;"); break;
      case '"': out += F("&quot;"); break;
      case '\'': out += F("&#39;"); break;
      default: out += c;
    }
  }
  return out;
}

void scanNetworks() {
  int n = WiFi.scanNetworks(false, false);
  networkCount = 0;
  for (int i = 0; i < n && networkCount < 20; i++) {
    String ssid = WiFi.SSID(i);
    if (ssid.isEmpty()) continue;
    bool dup = false;
    for (int j = 0; j < networkCount; j++) dup |= networks[j] == ssid;
    if (!dup) networks[networkCount++] = ssid;
  }
  WiFi.scanDelete();
  Serial.printf("[setup] %d networks found\n", networkCount);
}

const char PAGE_HEAD[] PROGMEM = R"HTML(<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>MySmartGate setup</title>
<style>
*{box-sizing:border-box}body{margin:0;font:16px/1.45 system-ui,-apple-system,sans-serif;background:#07090d;color:#e8ecf1}
main{max-width:420px;margin:0 auto;padding:24px 18px 40px}h1{font-size:22px;margin:0 0 4px}
.sub{color:#8b95a3;margin:0 0 20px;font-size:14px}label{display:block;font-size:14px;color:#aab3bf;margin:16px 0 6px}
input{width:100%;min-height:48px;border-radius:12px;border:1px solid #2a313b;background:#11151b;color:#fff;padding:0 14px;font-size:16px}
input:focus{outline:none;border-color:#34d399}.code{font:600 28px ui-monospace,monospace;letter-spacing:.2em;text-align:center}
button{width:100%;min-height:52px;margin-top:24px;border:0;border-radius:12px;background:#10b981;color:#000;font-size:17px;font-weight:700}
.hint{font-size:12px;color:#6b7684;margin-top:4px}.note{border-radius:12px;padding:12px 14px;font-size:14px;margin-bottom:16px}
.warn{background:#3b2a0a;color:#fcd34d}.err{background:#3b0d0d;color:#fca5a5}.ok{background:#06301f;color:#6ee7b7}
a{color:#34d399}.spin{width:36px;height:36px;border:4px solid #1f2937;border-top-color:#34d399;border-radius:50%;margin:24px auto;animation:s 1s linear infinite}
@keyframes s{to{transform:rotate(360deg)}}
</style></head><body><main><h1>MySmartGate setup</h1>)HTML";

void sendForm(const String &error) {
  String h = FPSTR(PAGE_HEAD);
  h += F("<p class=\"sub\">Connect this gate controller to Wi-Fi and to your gate.</p>");
  if (reasonText.length()) h += "<div class=\"note warn\">" + esc(reasonText) + "</div>";
  if (error.length()) h += "<div class=\"note err\">" + esc(error) + "</div>";

  h += F("<form method=\"post\" action=\"/save\" autocomplete=\"off\">");
  h += F("<label for=\"ssid\">Wi-Fi network</label><input id=\"ssid\" name=\"ssid\" list=\"nets\" required maxlength=\"32\" value=\"");
  h += esc(pending.wifiSsid.length() ? pending.wifiSsid : current.wifiSsid);
  h += F("\"><datalist id=\"nets\">");
  for (int i = 0; i < networkCount; i++) h += "<option value=\"" + esc(networks[i]) + "\">";
  h += F("</datalist><div class=\"hint\">Pick from the list or type it. <a href=\"/?rescan=1\">Scan again</a></div>");

  h += F("<label for=\"pass\">Wi-Fi password</label><input id=\"pass\" name=\"pass\" type=\"password\" maxlength=\"64\">");
  if (current.wifiPass.length()) h += F("<div class=\"hint\">Leave empty to keep the saved password for the same network.</div>");

  h += F("<label for=\"code\">6-digit pairing code</label>"
         "<input id=\"code\" name=\"code\" class=\"code\" inputmode=\"numeric\" placeholder=\"123-456\" maxlength=\"7\"");
  h += current.isPaired() ? F(">") : F(" required>");
  h += current.isPaired()
           ? F("<div class=\"hint\">Already paired. Leave empty to change only the Wi-Fi.</div>")
           : F("<div class=\"hint\">In the app: Gate settings &rarr; Pair ESP32 device &rarr; Generate code.</div>");

  h += F("<label for=\"server\">Server URL</label><input id=\"server\" name=\"server\" type=\"url\" required value=\"");
  h += esc(current.apiBaseUrl.length() ? current.apiBaseUrl : String(DEFAULT_API_BASE_URL));
  h += F("\"><button type=\"submit\">Connect &amp; pair</button></form></main></body></html>");
  server.send(200, "text/html; charset=utf-8", h);
}

void sendProgress() {
  String h = FPSTR(PAGE_HEAD);
  h += F("<div id=\"box\"><div class=\"spin\"></div><p id=\"msg\" style=\"text-align:center\">Connecting…</p></div>"
         "<p class=\"hint\" style=\"text-align:center\">Your phone may drop off this network for a moment while the "
         "controller joins your Wi-Fi. If this page stops updating, check the gate in the app.</p>"
         "<script>"
         "function poll(){fetch('/status').then(r=>r.json()).then(s=>{"
         "document.getElementById('msg').textContent=s.message;"
         "if(s.state==='done'){document.getElementById('box').innerHTML='<div class=\"note ok\">'+s.message+'</div>';return}"
         "if(s.state==='error'||s.state==='idle'){location.href='/';return}"
         "setTimeout(poll,1500)}).catch(()=>setTimeout(poll,2000))}poll();"
         "</script></main></body></html>");
  server.send(200, "text/html; charset=utf-8", h);
}

String digitsOnly(const String &in) {
  String out;
  for (char c : in)
    if (c >= '0' && c <= '9') out += c;
    else if (c != '-' && c != ' ') return "";  // anything else: invalid
  return out;
}

void handleRoot() {
  lastActivity = millis();
  if (state == State::Connecting || state == State::Pairing || state == State::Done) return sendProgress();
  if (server.hasArg("rescan")) scanNetworks();
  if (state == State::Error) {  // show the failure once, then back to the plain form
    state = State::Idle;
    return sendForm(message);
  }
  sendForm("");
}

void handleSave() {
  lastActivity = millis();
  if (state == State::Connecting || state == State::Pairing) return sendProgress();

  pending = current;
  pending.wifiSsid = server.arg("ssid");
  pending.wifiSsid.trim();
  String pass = server.arg("pass");
  pending.wifiPass = (pass.isEmpty() && pending.wifiSsid == current.wifiSsid) ? current.wifiPass : pass;
  pending.apiBaseUrl = server.arg("server");
  pending.apiBaseUrl.trim();
  while (pending.apiBaseUrl.endsWith("/")) pending.apiBaseUrl.remove(pending.apiBaseUrl.length() - 1);
  pendingCode = digitsOnly(server.arg("code"));

  if (pending.wifiSsid.isEmpty()) return sendForm("Enter the Wi-Fi network name.");
  if (!pending.apiBaseUrl.startsWith("https://") && !pending.apiBaseUrl.startsWith("http://"))
    return sendForm("The server URL must start with https://");
  if (pendingCode.length() != 6 && !(pendingCode.isEmpty() && server.arg("code").length() == 0 && current.isPaired()))
    return sendForm("The pairing code has 6 digits, like 123-456.");

  WiFi.disconnect(false);
  WiFi.begin(pending.wifiSsid.c_str(), pending.wifiPass.c_str());
  setState(State::Connecting, "Connecting to " + pending.wifiSsid + "…");
  sendProgress();
}

void handleStatus() {
  lastActivity = millis();
  const char *s = state == State::Idle ? "idle"
                  : state == State::Connecting ? "connecting"
                  : state == State::Pairing ? "pairing"
                  : state == State::Done ? "done"
                                         : "error";
  JsonDocument doc;
  doc["state"] = s;
  doc["message"] = message;
  String out;
  serializeJson(doc, out);
  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "application/json", out);
}

void handleCaptive() {
  // Any other URL (OS connectivity checks included) -> the form, so the portal pops up.
  server.sendHeader("Location", String("http://") + AP_IP.toString() + "/", true);
  server.send(302, "text/plain", "");
}

// POST <server>/api/device/pair. Returns "" on success (pending filled in), else a user-facing error.
String pairWithServer() {
  String url = pending.apiBaseUrl + "/api/device/pair";
  WiFiClientSecure tls;
  WiFiClient plain;
  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setConnectTimeout(HTTP_TIMEOUT_MS);
  bool begun;
  if (url.startsWith("https://")) {
#ifdef API_ROOT_CA
    tls.setCACert(API_ROOT_CA);
#else
    tls.setInsecure();  // encrypted, certificate not verified (see config.h)
#endif
    begun = http.begin(tls, url);
  } else {
    begun = http.begin(plain, url);  // local development server only
  }
  if (!begun) return "Invalid server URL.";
  http.addHeader("Content-Type", "application/json");

  JsonDocument body;
  body["pairing_code"] = pendingCode;
  String payload;
  serializeJson(body, payload);
  int code = http.POST(payload);
  String resp = http.getString();
  http.end();

  if (code == 404) return "The pairing code is wrong or expired. Generate a new one in the app.";
  if (code == 429) return "Too many wrong codes. Wait 10 minutes and try again.";
  if (code == 400) return "The pairing code has 6 digits, like 123-456.";
  if (code != 200) return "Server error (HTTP " + String(code) + "). Check the server URL.";

  JsonDocument doc;
  if (deserializeJson(doc, resp)) return "Unexpected server response.";
  pending.gateId = doc["gate_id"] | "";
  pending.deviceSecret = doc["device_secret"] | "";
  pending.supabaseUrl = doc["supabase_url"] | "";
  pending.supabaseAnonKey = doc["supabase_anon_key"] | "";
  if (!pending.isPaired()) return "Incomplete server response.";
  // Never print device_secret.
  Serial.printf("[setup] paired with gate %s\n", pending.gateId.c_str());
  return "";
}

}  // namespace

namespace SetupPortal {

void begin(const DeviceConfig &cfg, const String &reason) {
  current = cfg;
  pending = cfg;
  reasonText = reason;
  Serial.printf("[setup] starting portal \"%s\" (%s)\n", SETUP_AP_SSID, reason.c_str());

  WiFi.persistent(false);
  WiFi.disconnect(true);
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAPConfig(AP_IP, AP_IP, IPAddress(255, 255, 255, 0));
  WiFi.softAP(SETUP_AP_SSID);
  scanNetworks();

  dns.setErrorReplyCode(DNSReplyCode::NoError);
  dns.start(53, "*", AP_IP);

  server.on("/", HTTP_GET, handleRoot);
  server.on("/save", HTTP_POST, handleSave);
  server.on("/status", HTTP_GET, handleStatus);
  server.onNotFound(handleCaptive);
  server.begin();

  lastActivity = millis();
  setState(State::Idle, "Waiting for setup");
}

void loop() {
  dns.processNextRequest();
  server.handleClient();
  unsigned long now = millis();

  // Slow blink: setup mode.
  digitalWrite(PIN_STATUS_LED, (now / 500) % 2);

  switch (state) {
    case State::Connecting:
      if (WiFi.status() == WL_CONNECTED) {
        Serial.printf("[setup] joined %s, IP %s\n", pending.wifiSsid.c_str(), WiFi.localIP().toString().c_str());
        if (pendingCode.isEmpty()) {  // Wi-Fi change only, keep the pairing
          setState(State::Done, "Wi-Fi saved. The controller restarts and goes online.");
          DeviceStore::save(pending);
        } else {
          setState(State::Pairing, "Wi-Fi connected. Pairing with your gate…");
        }
      } else if (now - stateSince > WIFI_CONNECT_TIMEOUT_MS) {
        WiFi.disconnect(false);
        setState(State::Error, "Could not join \"" + pending.wifiSsid + "\". Check the network name and password.");
      }
      break;

    case State::Pairing: {
      server.handleClient();  // let the phone see "Pairing…" before the blocking HTTPS call
      String err = pairWithServer();
      if (err.length()) {
        setState(State::Error, err);
      } else if (!DeviceStore::save(pending)) {
        setState(State::Error, "Could not save the settings on the device. Try again.");
      } else {
        setState(State::Done, "Paired! The controller restarts and goes online. You can close this page.");
      }
      break;
    }

    case State::Done:
      if (now - stateSince > 4000) {
        Serial.println("[setup] rebooting into normal mode");
        delay(100);
        ESP.restart();
      }
      break;

    case State::Error:  // shown by the next GET /, which returns to Idle
    case State::Idle:
      // A provisioned device that fell into the portal (router down?) retries its Wi-Fi later.
      if (current.isProvisioned() && now - lastActivity > PORTAL_IDLE_RESTART_MS) {
        Serial.println("[setup] idle - rebooting to retry the saved Wi-Fi");
        delay(100);
        ESP.restart();
      }
      break;
  }
}

}  // namespace SetupPortal
