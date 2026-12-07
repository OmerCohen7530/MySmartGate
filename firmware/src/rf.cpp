#include "rf.h"

#include <RCSwitch.h>

#include "config.h"

namespace {
RCSwitch rc;  // receiver (interrupt on PIN_RF_RX)
// Separate transmitter: RCSwitch::send() disables receiving on its own instance while it sends, so
// with one instance the board could never hear its own FS1000A (bench loopback, `rftx` while learning).
RCSwitch tx;
bool rxOn = false;
RfCapture candidate = {0, 0, 0, 0};
}  // namespace

namespace Rf {

void begin() {
  tx.enableTransmit(PIN_RF_TX);
  tx.setRepeatTransmit(RF_REPEAT);
  pinMode(PIN_RF_RX, INPUT);
}

bool sendOpen(const DeviceConfig &cfg) {
  if (!cfg.hasRf()) {
    Serial.println("[rf] no remote learned - nothing to send");
    return false;
  }
  tx.setProtocol(cfg.rfProtocol);
  tx.setPulseLength(cfg.rfPulseUs);  // after setProtocol, which resets it to the protocol default
  digitalWrite(PIN_STATUS_LED, HIGH);
  tx.send(cfg.rfCode, cfg.rfBits);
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
  Serial.printf("[rf] heard %s, %u bits, protocol %u, %u us\n", codeHint(got.code).c_str(), got.bits, got.protocol,
                got.pulseUs);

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

bool pollAny(RfCapture &out) {
  if (!rxOn || !rc.available()) return false;
  out = {(uint32_t)rc.getReceivedValue(), (uint16_t)rc.getReceivedBitlength(), (uint16_t)rc.getReceivedProtocol(),
         (uint16_t)rc.getReceivedDelay()};
  rc.resetAvailable();
  return out.code != 0;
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

// --- Bench diagnostics ----------------------------------------------------------------------

namespace {
volatile uint32_t edgeCount = 0;
void IRAM_ATTR onEdge() { edgeCount++; }
}  // namespace

uint32_t countRxEdges(uint32_t ms) {
  bool wasOn = rxOn;
  if (wasOn) rc.disableReceive();
  pinMode(PIN_RF_RX, INPUT_PULLDOWN);  // an unconnected pin then reads a steady LOW, not noise
  edgeCount = 0;
  attachInterrupt(digitalPinToInterrupt(PIN_RF_RX), onEdge, CHANGE);
  delay(ms);
  detachInterrupt(digitalPinToInterrupt(PIN_RF_RX));
  pinMode(PIN_RF_RX, INPUT);
  if (wasOn) rc.enableReceive(digitalPinToInterrupt(PIN_RF_RX));
  return edgeCount;
}

void sendRaw(uint32_t code, uint16_t bits, uint16_t protocol, uint16_t pulseUs, uint8_t repeat) {
  tx.setProtocol(protocol);
  if (pulseUs) tx.setPulseLength(pulseUs);
  tx.setRepeatTransmit(repeat);
  digitalWrite(PIN_STATUS_LED, HIGH);
  tx.send(code, bits);
  digitalWrite(PIN_STATUS_LED, LOW);
  tx.setRepeatTransmit(RF_REPEAT);
}

bool loopbackTest(RfCapture &got) {
  static const uint32_t TEST_CODE = 0xA5C3E1;  // fixed bench pattern, not a real remote
  bool wasOn = rxOn;
  rc.resetAvailable();
  if (!wasOn) rc.enableReceive(digitalPinToInterrupt(PIN_RF_RX));
  bool ok = false;
  for (int round = 0; round < 3 && !ok; round++) {
    sendRaw(TEST_CODE, 24, 1, 350, 8);
    unsigned long until = millis() + 300;
    while (millis() < until) {
      if (rc.available()) {
        got = {(uint32_t)rc.getReceivedValue(), (uint16_t)rc.getReceivedBitlength(),
               (uint16_t)rc.getReceivedProtocol(), (uint16_t)rc.getReceivedDelay()};
        rc.resetAvailable();
        if (got.code == TEST_CODE && got.bits == 24) { ok = true; break; }
      }
      delay(1);
    }
  }
  if (!wasOn) rc.disableReceive();
  return ok;
}

}  // namespace Rf
