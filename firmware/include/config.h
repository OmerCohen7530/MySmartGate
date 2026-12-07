// MySmartGate — hardware wiring, timing and defaults. No secrets here: Wi-Fi, gate credentials and
// the learned RF remote code all live in NVS (setup portal / "Learn remote" in the app).
#pragma once

// --- 433 MHz radio: FS1000A transmitter + MX-RM-5V receiver (ESP32 30-pin "32D" board) -------
//  FS1000A (TX)   ESP32                 MX-RM-5V (RX)   ESP32
//  VCC   -> VIN (5 V)                   VCC   -> VIN (5 V)
//  GND   -> GND                         GND   -> GND
//  DATA  -> GPIO 26 (D26)               DATA  -> GPIO 27 through a divider: DATA-1k-GPIO27-2k-GND
//  ATAD/ANT: 17.3 cm wire               (the receiver outputs 5 V; ESP32 inputs are 3.3 V only)
#define PIN_RF_TX       26     // FS1000A DATA (D26: top pin row, free on a breadboard; not a strapping pin)
#define PIN_RF_RX       27     // MX-RM-5V DATA (via 1k/2k divider)
#define RF_REPEAT       12     // RCSwitch repeats per OPEN burst
#define RF_LEARN_TIMEOUT_MS 30000UL
#define RF_LEARN_MIN_BITS   12  // shorter decodes are treated as noise

#define PIN_STATUS_LED  2      // on-board LED on most ESP32 dev boards
#define PIN_BOOT_BUTTON 0      // on-board BOOT button (active LOW)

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
// By default HTTPS/WSS are encrypted but certificates are NOT verified. To verify them, define
// SUPABASE_ROOT_CA and/or API_ROOT_CA (PEM strings) via build_flags or a local header.
