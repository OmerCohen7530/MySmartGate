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

  // Learned gate remote (fixed code). rfCode == 0: nothing learned yet. The device still goes
  // online without it, so the remote can be learned from the app after pairing.
  uint32_t rfCode = 0;
  uint16_t rfBits = 0;
  uint16_t rfProtocol = 1;
  uint16_t rfPulseUs = 350;

  bool hasWifi() const { return wifiSsid.length() > 0; }
  bool isPaired() const { return gateId.length() && deviceSecret.length() && supabaseUrl.length() && supabaseAnonKey.length(); }
  bool isProvisioned() const { return hasWifi() && isPaired(); }
  bool hasRf() const { return rfCode != 0 && rfBits > 0; }
  // "abc.supabase.co" from supabaseUrl.
  String supabaseHost() const;
};

namespace DeviceStore {
DeviceConfig load();
bool save(const DeviceConfig &cfg);
bool saveRf(const DeviceConfig &cfg);  // only the rf_* keys
void clear();  // factory reset
}  // namespace DeviceStore
