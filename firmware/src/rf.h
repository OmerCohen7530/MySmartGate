// MySmartGate — 433 MHz radio: FS1000A transmitter + MX-RM-5V receiver, both driven by RCSwitch.
#pragma once
#include "device_store.h"

struct RfCapture {
  uint32_t code;
  uint16_t bits;
  uint16_t protocol;
  uint16_t pulseUs;
};

namespace Rf {
void begin();                              // TX pin; RX stays off until learning
bool sendOpen(const DeviceConfig &cfg);    // one OPEN burst with the learned code; false if none
void startLearn();                         // enable RX (interrupt on PIN_RF_RX)
bool pollLearn(RfCapture &out);            // true once the same valid code was decoded twice
void stopLearn();                          // disable RX
bool learning();
String codeHint(uint32_t code);            // "…4567": safe to show/log, the full code is not
}  // namespace Rf
