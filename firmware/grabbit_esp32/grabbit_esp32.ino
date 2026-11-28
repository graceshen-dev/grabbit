/*
 * Grabbit — Wearable Hair Claw Clip & ESP32 Control Hub Firmware
 * ----------------------------------------------------------------------
 * Modes:
 *  - STEALTH    : No LED glow (OFF) and NO vibration (motor OFF)
 *  - STANDBY    : Glows GREEN + brief confirmation vibration (unless Stealth)
 *                 Gateway keeps Influencer USB-C Mic ON listening for trigger words (Camera OFF)
 *  - HIGH_ALERT : Glows RED + active alert vibration (unless Stealth)
 *                 Gateway turns BOTH Logitech USB Camera + Influencer Mic ON & sends alerts
 *
 * Controls:
 *  - Short press GPIO 13 (< 700ms) : Toggle STANDBY <-> HIGH_ALERT
 *  - Long press GPIO 13 (>= 700ms) or press GPIO 12 : Toggle STEALTH
 */

#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>

// ===================== USER CONFIGURATION =====================
const char* WIFI_SSID = "YOUR_WIFI_SSID";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

// Edge Gateway (Laptop running Grabbit FastAPI backend on port 8000)
const char* GATEWAY_EVENT_URL = "http://192.168.1.100:8000/api/hardware/esp32-event";

// GPIO Pin Mapping (ESP32 DevKit v1)
constexpr int PIN_BUTTON         = 13;  // Main tactile button (Short: Alert/Standby, Long: Stealth)
constexpr int PIN_STEALTH_BUTTON = 12;  // Optional dedicated Stealth tactile button to GND
constexpr int PIN_LED_RED        = 25;  // Through 220 ohm resistor
constexpr int PIN_LED_GREEN      = 26;  // Through 220 ohm resistor
constexpr int PIN_LED_BLUE       = 27;  // Through 220 ohm resistor
constexpr int PIN_HAPTIC_MOTOR   = 14;  // To NPN transistor base via 1k ohm resistor

constexpr bool LED_COMMON_ANODE = false;
// ==============================================================

enum DeviceState {
  STATE_STANDBY = 0,
  STATE_HIGH_ALERT = 1
};

WebServer server(80);

DeviceState currentState = STATE_STANDBY;
bool stealthMode = false;

// Main button debounce + long-press tracking
int lastRawBtn = HIGH;
int stableBtn = HIGH;
unsigned long lastDebounceMs = 0;
unsigned long btnPressedAtMs = 0;
bool longPressHandled = false;

// Optional stealth button debounce
int lastRawStealthBtn = HIGH;
int stableStealthBtn = HIGH;
unsigned long lastStealthDebounceMs = 0;

constexpr unsigned long DEBOUNCE_DELAY_MS = 45;
constexpr unsigned long LONG_PRESS_MS = 700;

// Non-blocking haptic state machine
bool hapticActive = false;
bool hapticContinuous = false;
unsigned long hapticStartMs = 0;
int hapticPulsesRemaining = 0;
bool hapticPhaseOn = false;

const char* stateToString(DeviceState s) {
  return (s == STATE_HIGH_ALERT) ? "HIGH_ALERT" : "STANDBY";
}

const char* modeToString() {
  if (stealthMode) return "stealth";
  return (currentState == STATE_HIGH_ALERT) ? "high-alert" : "standby";
}

void writeLedChannel(int pin, bool on) {
  if (LED_COMMON_ANODE) {
    digitalWrite(pin, on ? LOW : HIGH);
  } else {
    digitalWrite(pin, on ? HIGH : LOW);
  }
}

void stopHaptic() {
  hapticActive = false;
  hapticContinuous = false;
  hapticPulsesRemaining = 0;
  hapticPhaseOn = false;
  digitalWrite(PIN_HAPTIC_MOTOR, LOW);
}

void applyOutputs() {
  if (stealthMode) {
    // Stealth: no glow, no vibration
    writeLedChannel(PIN_LED_RED, false);
    writeLedChannel(PIN_LED_GREEN, false);
    writeLedChannel(PIN_LED_BLUE, false);
    stopHaptic();
    return;
  }

  if (currentState == STATE_HIGH_ALERT) {
    writeLedChannel(PIN_LED_RED, true);
    writeLedChannel(PIN_LED_GREEN, false);
    writeLedChannel(PIN_LED_BLUE, false);
  } else {
    writeLedChannel(PIN_LED_RED, false);
    writeLedChannel(PIN_LED_GREEN, true);
    writeLedChannel(PIN_LED_BLUE, false);
  }
}

void startHapticPulses(int pulses, bool continuousAlert = false) {
  if (stealthMode) {
    stopHaptic();
    return;
  }
  hapticActive = true;
  hapticContinuous = continuousAlert;
  hapticPulsesRemaining = pulses;
  hapticPhaseOn = true;
  hapticStartMs = millis();
  digitalWrite(PIN_HAPTIC_MOTOR, HIGH);
}

void updateHapticPattern() {
  if (stealthMode || !hapticActive) {
    if (hapticActive) stopHaptic();
    return;
  }

  unsigned long elapsed = millis() - hapticStartMs;
  unsigned long onDuration = hapticContinuous ? 350 : 200;
  unsigned long offDuration = hapticContinuous ? 250 : 120;

  if (hapticPhaseOn && elapsed >= onDuration) {
    digitalWrite(PIN_HAPTIC_MOTOR, LOW);
    hapticPhaseOn = false;
    hapticStartMs = millis();
    if (!hapticContinuous) {
      hapticPulsesRemaining--;
      if (hapticPulsesRemaining <= 0) {
        hapticActive = false;
      }
    }
  } else if (!hapticPhaseOn && elapsed >= offDuration) {
    digitalWrite(PIN_HAPTIC_MOTOR, HIGH);
    hapticPhaseOn = true;
    hapticStartMs = millis();
  }
}

void notifyGateway(const char* modeName, const char* source) {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.setTimeout(1500);
  if (http.begin(GATEWAY_EVENT_URL)) {
    http.addHeader("Content-Type", "application/json");
    String payload = String("{\"mode\":\"") + modeName +
                     "\",\"state\":\"" + stateToString(currentState) +
                     "\",\"stealth\":" + (stealthMode ? "true" : "false") +
                     ",\"source\":\"" + source + "\"}";
    http.POST(payload);
    http.end();
  }
}

void transitionTo(DeviceState nextState, const char* source, bool notify) {
  currentState = nextState;
  applyOutputs();
  if (!stealthMode) {
    if (nextState == STATE_HIGH_ALERT) {
      startHapticPulses(0, true);  // Active vibrating in high-alert unless stealth
    } else {
      startHapticPulses(1, false); // Single confirmation buzz for standby unless stealth
    }
  }
  Serial.printf("[Grabbit] State -> %s (stealth=%s, source=%s)\n",
                stateToString(currentState), stealthMode ? "true" : "false", source);
  if (notify) {
    notifyGateway(nextState == STATE_HIGH_ALERT ? "high-alert" : "standby", source);
  }
}

void setStealth(bool enabled, const char* source, bool notify) {
  stealthMode = enabled;
  applyOutputs();
  if (!stealthMode && currentState == STATE_HIGH_ALERT) {
    startHapticPulses(0, true);
  } else if (!stealthMode && currentState == STATE_STANDBY) {
    startHapticPulses(1, false);
  }
  Serial.printf("[Grabbit] Stealth -> %s (source=%s)\n", stealthMode ? "ON" : "OFF", source);
  if (notify) {
    notifyGateway(stealthMode ? "stealth" : (currentState == STATE_HIGH_ALERT ? "high-alert" : "standby"), source);
  }
}

void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
}

String buildStatusJson() {
  String ip = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : "0.0.0.0";
  String json = "{";
  json += "\"state\":\"" + String(stateToString(currentState)) + "\",";
  json += "\"mode\":\"" + String(modeToString()) + "\",";
  json += "\"stealth\":" + String(stealthMode ? "true" : "false") + ",";
  json += "\"haptic_active\":" + String(hapticActive ? "true" : "false") + ",";
  json += "\"led_color\":\"" + String(stealthMode ? "OFF" : (currentState == STATE_HIGH_ALERT ? "RED" : "GREEN")) + "\",";
  json += "\"ip\":\"" + ip + "\",";
  json += "\"uptime_ms\":" + String(millis());
  json += "}";
  return json;
}

void handleOptions() { sendCorsHeaders(); server.send(204); }

void handleStatus() {
  sendCorsHeaders();
  server.send(200, "application/json", buildStatusJson());
}

void handleTrigger() {
  transitionTo(STATE_HIGH_ALERT, "gateway_http", false);
  sendCorsHeaders();
  server.send(200, "application/json", buildStatusJson());
}

void handleStandby() {
  transitionTo(STATE_STANDBY, "gateway_http", false);
  sendCorsHeaders();
  server.send(200, "application/json", buildStatusJson());
}

void handleToggle() {
  DeviceState next = (currentState == STATE_STANDBY) ? STATE_HIGH_ALERT : STATE_STANDBY;
  transitionTo(next, "gateway_http", false);
  sendCorsHeaders();
  server.send(200, "application/json", buildStatusJson());
}

void handleStealth() {
  bool nextStealth = !stealthMode;
  if (server.hasArg("enabled")) {
    String val = server.arg("enabled");
    nextStealth = (val == "true" || val == "1");
  }
  setStealth(nextStealth, "gateway_http", false);
  sendCorsHeaders();
  server.send(200, "application/json", buildStatusJson());
}

void handleBuzz() {
  if (!stealthMode) {
    startHapticPulses(1, currentState == STATE_HIGH_ALERT);
  }
  sendCorsHeaders();
  server.send(200, "application/json", buildStatusJson());
}

void setup() {
  Serial.begin(115200);
  delay(200);

  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_STEALTH_BUTTON, INPUT_PULLUP);
  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_LED_BLUE, OUTPUT);
  pinMode(PIN_HAPTIC_MOTOR, OUTPUT);
  digitalWrite(PIN_HAPTIC_MOTOR, LOW);

  applyOutputs();

  Serial.printf("[Grabbit] Connecting to Wi-Fi: %s\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 12000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[Grabbit] ESP32 IP Address: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("[Grabbit] Wi-Fi offline; physical buttons still operate locally.");
  }

  server.on("/status", HTTP_GET, handleStatus);
  server.on("/status", HTTP_OPTIONS, handleOptions);
  server.on("/trigger", HTTP_POST, handleTrigger);
  server.on("/trigger", HTTP_GET, handleTrigger);
  server.on("/trigger", HTTP_OPTIONS, handleOptions);
  server.on("/high-alert", HTTP_POST, handleTrigger);
  server.on("/high-alert", HTTP_GET, handleTrigger);
  server.on("/high-alert", HTTP_OPTIONS, handleOptions);
  server.on("/standby", HTTP_POST, handleStandby);
  server.on("/standby", HTTP_GET, handleStandby);
  server.on("/standby", HTTP_OPTIONS, handleOptions);
  server.on("/toggle", HTTP_POST, handleToggle);
  server.on("/toggle", HTTP_OPTIONS, handleOptions);
  server.on("/stealth", HTTP_POST, handleStealth);
  server.on("/stealth", HTTP_GET, handleStealth);
  server.on("/stealth", HTTP_OPTIONS, handleOptions);
  server.on("/buzz", HTTP_POST, handleBuzz);
  server.on("/buzz", HTTP_OPTIONS, handleOptions);

  server.begin();
  Serial.println("[Grabbit] HTTP Hardware Sync Server started on port 80.");
}

void loop() {
  server.handleClient();
  updateHapticPattern();

  // Main button: short press toggles STANDBY <-> HIGH_ALERT, long press (>= 700ms) toggles STEALTH
  int raw = digitalRead(PIN_BUTTON);
  if (raw != lastRawBtn) lastDebounceMs = millis();
  if ((millis() - lastDebounceMs) > DEBOUNCE_DELAY_MS) {
    if (raw != stableBtn) {
      stableBtn = raw;
      if (stableBtn == LOW) {
        btnPressedAtMs = millis();
        longPressHandled = false;
      } else {
        if (!longPressHandled) {
          DeviceState next = (currentState == STATE_STANDBY) ? STATE_HIGH_ALERT : STATE_STANDBY;
          transitionTo(next, "esp32_button", true);
        }
      }
    } else if (stableBtn == LOW && !longPressHandled && (millis() - btnPressedAtMs) >= LONG_PRESS_MS) {
      longPressHandled = true;
      setStealth(!stealthMode, "esp32_long_press", true);
    }
  }
  lastRawBtn = raw;

  // Optional dedicated Stealth button (GPIO 12)
  int rawStealth = digitalRead(PIN_STEALTH_BUTTON);
  if (rawStealth != lastRawStealthBtn) lastStealthDebounceMs = millis();
  if ((millis() - lastStealthDebounceMs) > DEBOUNCE_DELAY_MS) {
    if (rawStealth != stableStealthBtn) {
      stableStealthBtn = rawStealth;
      if (stableStealthBtn == LOW) {
        setStealth(!stealthMode, "esp32_stealth_button", true);
      }
    }
  }
  lastRawStealthBtn = rawStealth;
}
