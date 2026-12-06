// MySmartGate — first-run / reset setup: open AP "MySmartGate-Setup" + captive portal.
//
// The phone joins the AP, the OS pops up the portal (every DNS name resolves to 192.168.4.1), and
// the form asks for Wi-Fi, the 6-digit pairing code from the app and the server URL. On submit the
// ESP32 joins that Wi-Fi, POSTs the code to <server>/api/device/pair, stores the returned gate
// credentials in NVS and reboots into normal mode.
#pragma once
#include "device_store.h"

namespace SetupPortal {
// `reason` is shown at the top of the form (e.g. why the device is in setup mode).
void begin(const DeviceConfig &current, const String &reason);
void loop();  // call from loop(); never returns control to normal mode (reboots on success)
}  // namespace SetupPortal
