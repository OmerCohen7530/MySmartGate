// MySmartGate — device credentials in NVS (ESP32 Preferences), written by the setup portal.
#pragma once
#include <Arduino.h>

struct DeviceConfig {
  String wifiSsid;
  String wifiPass;
  String apiBaseUrl;       // e.g. https://my-smart-gate.vercel.app (pairing endpoint)
  String gateId;
  String deviceSecret;     // plaintext only here; the database keeps its SHA-256
  String supabaseUrl;      // e.g. https://abc.supabase.co
  String supabaseAnonKey;  // public anon / publishable key

  bool hasWifi() const { return wifiSsid.length() > 0; }
  bool isPaired() const { return gateId.length() && deviceSecret.length() && supabaseUrl.length() && supabaseAnonKey.length(); }
  bool isProvisioned() const { return hasWifi() && isPaired(); }
  // "abc.supabase.co" from supabaseUrl.
  String supabaseHost() const;
};

namespace DeviceStore {
DeviceConfig load();
bool save(const DeviceConfig &cfg);
void clear();  // factory reset
}  // namespace DeviceStore
