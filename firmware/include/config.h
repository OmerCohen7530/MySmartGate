// MySmartGate — hardware wiring, timing and defaults. No secrets here: Wi-Fi and gate credentials
// live in NVS (written by the setup portal), the RF code in rf_config.h (git-ignored).
#pragma once

// --- CC1101 wiring (ESP32 VSPI) -------------------------------------------------------------
//  CC1101   ESP32
//  VCC   -> 3V3          (never 5 V)
//  GND   -> GND
//  SCK   -> GPIO 18
//  MISO  -> GPIO 19 (GDO1)
//  MOSI  -> GPIO 23
//  CSN   -> GPIO 5
//  GDO0  -> GPIO 4       (data line driven by RCSwitch)
#define PIN_CC1101_SCK  18
#define PIN_CC1101_MISO 19
#define PIN_CC1101_MOSI 23
#define PIN_CC1101_CSN  5
#define PIN_CC1101_GDO0 4

#define PIN_STATUS_LED  2      // on-board LED on most ESP32 dev boards
#define PIN_BOOT_BUTTON 0      // on-board BOOT button (active LOW)
#define CC1101_TX_POWER 10     // dBm: -30, -20, -15, -10, 0, 5, 7, 10

// --- Provisioning ---------------------------------------------------------------------------
#define DEFAULT_API_BASE_URL     "https://my-smart-gate.vercel.app"
#define SETUP_AP_SSID            "MySmartGate-Setup"   // open network, only while in setup mode
#define FACTORY_RESET_HOLD_MS    5000UL   // hold BOOT this long: wipe NVS and reboot into setup
#define WIFI_CONNECT_TIMEOUT_MS  20000UL  // no Wi-Fi within this after boot -> setup portal
#define PORTAL_IDLE_RESTART_MS   300000UL // provisioned device left in the portal: reboot and retry Wi-Fi

// --- Timing ---------------------------------------------------------------------------------
#define PHOENIX_HEARTBEAT_MS        25000UL  // Supabase Realtime expects one at least every 30 s
#define PHOENIX_MISSED_HEARTBEATS   2        // force a reconnect after this many unanswered
#define CHANNEL_REJOIN_MS           5000UL
#define WS_RECONNECT_MS             5000UL
#define WIFI_BACKOFF_MIN_MS         2000UL
#define WIFI_BACKOFF_MAX_MS         60000UL
#define WIFI_RESTART_AFTER_MS       600000UL // reboot if Wi-Fi is down for 10 min
#define CHECKIN_RETRY_MS            30000UL  // boot check-in retry while the API is unreachable
#define EVENT_MAX_AGE_S             15       // reject queued events older than this
#define HTTP_TIMEOUT_MS             8000

// --- TLS ------------------------------------------------------------------------------------
// By default HTTPS/WSS are encrypted but certificates are NOT verified. To verify them, define the
// root CA(s) in rf_config.h, e.g.:
//   #define SUPABASE_ROOT_CA "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n"
//   #define API_ROOT_CA      "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n"
