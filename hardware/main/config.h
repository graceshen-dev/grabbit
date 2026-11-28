#pragma once
#include <Arduino.h>

#define PIN_LED_GREEN 26
#define PIN_LED_RED 27
#define PIN_BTN_MODE 32
#define PIN_BTN_PANIC 33
// bluetooth UUID data
#define SERVICE_UUID "12345678-1234-1234-1234-1234567890ab"
#define CMD_UUID "12345678-1234-1234-1234-1234567890ac"  // app to ESP32 for writing
#define STATUS_UUID "12345678-1234-1234-1234-1234567890ad"  // ESP32 to app for notify/read
#define BLE_NAME "SafetyClip"
// buttons timings
#define DEBOUNCE_MS 30
#define PANIC_HOLD_MS 1500 // hold yellow trigger alert
#define CANCEL_HOLD_MS 3000 // hold yellow cancel alert
#define MODE_SHORT_MAX 800 // switchinhg mode press shorter counts as false alarm
#define TAP_COUNT 3
#define TAP_WINDOW_MS 2000