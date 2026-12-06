#include "rf.h"

#include <RCSwitch.h>

#include "config.h"

namespace {
RCSwitch rc;
bool rxOn = false;
RfCapture candidate = {0, 0, 0, 0};
}  // namespace

namespace Rf {

void begin() {
  rc.enableTransmit(PIN_RF_TX);
  rc.setRepeatTransmit(RF_REPEAT);
  pinMode(PIN_RF_RX, INPUT);
}

bool sendOpen(const DeviceConfig &cfg) {
  if (!cfg.hasRf()) {
    Serial.println("[rf] no remote learned - nothing to send");
    return false;
  }
  rc.setProtocol(cfg.rfProtocol);
  rc.setPulseLength(cfg.rfPulseUs);  // after setProtocol, which resets it to the protocol default
  digitalWrite(PIN_STATUS_LED, HIGH);
  rc.send(cfg.rfCode, cfg.rfBits);
  digitalWrite(PIN_STATUS_LED, LOW);
  Serial.printf("[rf] OPEN burst sent (%u bits, protocol %u, %u us)\n", cfg.rfBits, cfg.rfProtocol, cfg.rfPulseUs);
  return true;
}

void startLearn() {
  candidate = {0, 0, 0, 0};
  rc.resetAvailable();
  rc.enableReceive(digitalPinToInterrupt(PIN_RF_RX));
  rxOn = true;
  Serial.println("[rf] learning: press the remote's open button near the controller");
}

bool pollLearn(RfCapture &out) {
  if (!rxOn || !rc.available()) return false;
  RfCapture got = {(uint32_t)rc.getReceivedValue(), (uint16_t)rc.getReceivedBitlength(),
                   (uint16_t)rc.getReceivedProtocol(), (uint16_t)rc.getReceivedDelay()};
  rc.resetAvailable();
  if (got.code == 0 || got.bits < RF_LEARN_MIN_BITS) return false;  // noise

  // Remotes repeat their frame many times per press: requiring two identical decodes in a row
  // filters out the odd garbage frame from other 433 MHz devices.
  if (got.code == candidate.code && got.bits == candidate.bits && got.protocol == candidate.protocol) {
    out = got;
    out.pulseUs = (uint16_t)((got.pulseUs + candidate.pulseUs) / 2);
    return true;
  }
  candidate = got;
  return false;
}

void stopLearn() {
  if (rxOn) rc.disableReceive();
  rxOn = false;
}

bool learning() { return rxOn; }

String codeHint(uint32_t code) {
  String s = String(code);
  return s.length() > 4 ? String("\xE2\x80\xA6") + s.substring(s.length() - 4) : s;
}

}  // namespace Rf
