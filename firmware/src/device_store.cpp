#include "device_store.h"

#include <Preferences.h>

#include "config.h"

// NVS keys are limited to 15 characters.
static const char *NS = "mysmartgate";
static const char *K_WIFI_SSID = "wifi_ssid";
static const char *K_WIFI_PASS = "wifi_pass";
static const char *K_API_BASE = "api_base_url";
static const char *K_GATE_ID = "gate_id";
static const char *K_SECRET = "device_secret";
static const char *K_SB_URL = "supabase_url";
static const char *K_SB_KEY = "supabase_key";  // supabase_anon_key

String DeviceConfig::supabaseHost() const {
  String h = supabaseUrl;
  if (h.startsWith("https://")) h = h.substring(8);
  else if (h.startsWith("http://")) h = h.substring(7);
  int slash = h.indexOf('/');
  if (slash >= 0) h = h.substring(0, slash);
  return h;
}

namespace DeviceStore {

DeviceConfig load() {
  Preferences p;
  DeviceConfig c;
  if (!p.begin(NS, true)) {  // namespace does not exist yet: factory-fresh
    c.apiBaseUrl = DEFAULT_API_BASE_URL;
    return c;
  }
  c.wifiSsid = p.getString(K_WIFI_SSID, "");
  c.wifiPass = p.getString(K_WIFI_PASS, "");
  c.apiBaseUrl = p.getString(K_API_BASE, DEFAULT_API_BASE_URL);
  c.gateId = p.getString(K_GATE_ID, "");
  c.deviceSecret = p.getString(K_SECRET, "");
  c.supabaseUrl = p.getString(K_SB_URL, "");
  c.supabaseAnonKey = p.getString(K_SB_KEY, "");
  p.end();
  if (c.apiBaseUrl.isEmpty()) c.apiBaseUrl = DEFAULT_API_BASE_URL;
  return c;
}

bool save(const DeviceConfig &c) {
  Preferences p;
  if (!p.begin(NS, false)) return false;
  bool ok = true;
  ok &= p.putString(K_WIFI_SSID, c.wifiSsid) == c.wifiSsid.length();
  ok &= p.putString(K_WIFI_PASS, c.wifiPass) == c.wifiPass.length();
  ok &= p.putString(K_API_BASE, c.apiBaseUrl) == c.apiBaseUrl.length();
  ok &= p.putString(K_GATE_ID, c.gateId) == c.gateId.length();
  ok &= p.putString(K_SECRET, c.deviceSecret) == c.deviceSecret.length();
  ok &= p.putString(K_SB_URL, c.supabaseUrl) == c.supabaseUrl.length();
  ok &= p.putString(K_SB_KEY, c.supabaseAnonKey) == c.supabaseAnonKey.length();
  p.end();
  return ok;
}

void clear() {
  Preferences p;
  if (p.begin(NS, false)) {
    p.clear();
    p.end();
  }
}

}  // namespace DeviceStore
