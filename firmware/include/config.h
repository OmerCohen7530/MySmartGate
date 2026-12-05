// MySmartGate — hardware wiring and timing (no secrets here).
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
#define CC1101_TX_POWER 10     // dBm: -30, -20, -15, -10, 0, 5, 7, 10

// --- Timing ---------------------------------------------------------------------------------
#define PHOENIX_HEARTBEAT_MS        25000UL  // Supabase Realtime expects one at least every 30 s
#define PHOENIX_MISSED_HEARTBEATS   2        // force a reconnect after this many unanswered
#define CHANNEL_REJOIN_MS           5000UL
#define WS_RECONNECT_MS             5000UL
#define WIFI_BACKOFF_MIN_MS         2000UL
#define WIFI_BACKOFF_MAX_MS         60000UL
#define WIFI_RESTART_AFTER_MS       600000UL // reboot if Wi-Fi is down for 10 min
#define EVENT_MAX_AGE_S             15       // reject queued events older than this
#define HTTP_TIMEOUT_MS             6000
