#include "button.h"
#include "config.h"
#include "mode.h"

struct BtnState {
  int pin;
  bool stable;
  bool lastRaw;
  unsigned long lastChange;
  unsigned long pressStart;
  bool longFired;
};

static BtnState bMode = {PIN_BTN_MODE, false, false, 0, 0, false};
static BtnState bPanic = {PIN_BTN_PANIC, false, false, 0, 0, false};

static void updateButton(BtnState &b, bool &pressed, bool &released) {
  bool raw = (digitalRead(b.pin) == LOW); // button pressed
  unsigned long now = millis();
  pressed = released = false;

  if (raw != b.lastRaw) {b.lastRaw = raw; b.lastChange = now;}

  if ((now - b.lastChange) > DEBOUNCE_MS && raw != b.stable){
    b.stable = raw;
    if (b.stable) {pressed = true; b.pressStart = now; b.longFired = false;}
    else {released = true;}
  }
}

void buttonsInit() {
  pinMode(PIN_BTN_MODE, INPUT_PULLUP);
  pinMode(PIN_BTN_PANIC, INPUT_PULLUP);
}

void buttonsUpdate() {
  bool pressed, released;

  updateButton(bMode, pressed, released);
  if (released && modeGet() != MODE_HIGH_ALERT) {
    if (millis() - bMode.pressStart < MODE_SHORT_MAX) {
      modeSet(modeIsStealth() ? MODE_STANDBY : MODE_STEALTH, SRC_MODE_BTN);
    }
  }
// hold 1.5s to trigger high alert
  updateButton(bPanic, pressed, released);
  if (bPanic.stable && !bPanic.longFired) {
    unsigned long held = millis() - bPanic.pressStart;
    if (modeGet() != MODE_HIGH_ALERT && held >= PANIC_HOLD_MS) {
      bPanic.longFired = true;
      modeSet(MODE_HIGH_ALERT, SRC_PANIC_BTN);
    } else if (modeGet() == MODE_HIGH_ALERT && held >= CANCEL_HOLD_MS) {
      bPanic.longFired = true;
      modeSet(modeIsStealth() ? MODE_STEALTH : MODE_STANDBY, SRC_PANIC_BTN);
    }
  }
}