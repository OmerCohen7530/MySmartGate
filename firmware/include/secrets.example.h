// MySmartGate device credentials — TEMPLATE.
//
//   cp include/secrets.example.h include/secrets.h
//
// secrets.h is git-ignored. Never commit it: DEVICE_SECRET and the RF code can open the gate.
#pragma once

// --- Wi-Fi ---------------------------------------------------------------------------------
#define WIFI_SSID     "your-wifi-ssid"
#define WIFI_PASSWORD "your-wifi-password"

// --- Supabase (Project Settings -> API) ----------------------------------------------------
// Host only, no "https://" and no trailing slash.
#define SUPABASE_HOST     "your-project-ref.supabase.co"
// The public anon key (same value as NEXT_PUBLIC_SUPABASE_ANON_KEY). NEVER the service-role key.
#define SUPABASE_ANON_KEY "eyJhbGciOi..."

// --- This gate (shown once on /gates/new) -------------------------------------------------
#define GATE_ID       "00000000-0000-0000-0000-000000000000"
#define DEVICE_SECRET "paste-the-48-hex-char-device-secret"

// --- RF code of your gate remote (fixed-code remotes only) --------------------------------
// Capture it with the SmartRC-CC1101 "ReceiveDemo_Advanced" example (or any RCSwitch receiver):
// it prints the decimal code, bit length, protocol and pulse length.
#define RF_CODE         1234567UL
#define RF_BITS         24
#define RF_PROTOCOL     1
#define RF_PULSE_US     350
#define RF_REPEAT       12      // RCSwitch repeats per send
#define RF_FREQUENCY    433.92  // MHz

// --- Optional: TLS root CA for *.supabase.co ----------------------------------------------
// Without it the connection is encrypted but the server certificate is NOT verified.
// To pin it, uncomment and paste the root CA of the chain printed by:
//   openssl s_client -showcerts -connect your-project-ref.supabase.co:443 </dev/null
// #define SUPABASE_ROOT_CA \
//   "-----BEGIN CERTIFICATE-----\n" \
//   "...\n" \
//   "-----END CERTIFICATE-----\n"
