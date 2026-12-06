// MySmartGate — RF code of your gate remote. TEMPLATE.
//
//   cp include/rf_config.example.h include/rf_config.h
//
// rf_config.h is git-ignored: a fixed code is enough to open the gate by replay, so keep it private.
// Wi-Fi and gate credentials are NOT here: the ESP32 gets them from the MySmartGate-Setup portal.
#pragma once

// Capture with the SmartRC-CC1101 "ReceiveDemo_Advanced" example (or any RCSwitch receiver):
// it prints the decimal code, bit length, protocol and pulse length. Fixed-code remotes only.
#define RF_CODE         1234567UL
#define RF_BITS         24
#define RF_PROTOCOL     1
#define RF_PULSE_US     350
#define RF_REPEAT       12      // RCSwitch repeats per send
#define RF_FREQUENCY    433.92  // MHz
