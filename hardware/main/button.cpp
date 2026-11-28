#include "button.h"
#include "config.h"
#include "mode.h"

struct BtnState{
  int pin;
  bool stable;
  bool lastRaw;
  unsigned long lastChange;
  unsigned long pressStart;
  bool longFired;
};

static BtnState bMode  = {PIN_BTN_MODE,  false, false, 0, 0, false};
static BtnState bPanic = {PIN_BTN_PANIC, false, false, 0, 0, false};

static unsigned long tapTimes[TAP_COUNT];
static uint8_t tapIdx = 0, tapN = 0;

static void updateButton(BtnState &b, bool &pressed, bool &released) {
  bool raw = (digitalRead(b.pin) == LOW);
  unsigned long now = millis();
  pressed = released = false;

  if (raw != b.lastRaw) { b.lastRaw = raw; b.lastChange = now; }

  if ((now - b.lastChange) > DEBOUNCE_MS && raw != b.stable) {
    b.stable = raw;
    if (b.stable) { pressed = true; b.pressStart = now; b.longFired = false; }
    else {released = true; }
  }
}

static bool registerTap(unsigned long now){
  tapTimes[tapIdx] = now;
  tapIdx = (tapIdx + 1) % TAP_COUNT;
  if (tapN < TAP_COUNT) tapN++;
  if (tapN == TAP_COUNT){
    unsigned long oldest = tapTimes[tapIdx];
    if (now - oldest <= TAP_WINDOW_MS) {tapN = 0; return true;}
  }
  return false;
}

void buttonsInit(){
  pinMode(PIN_BTN_MODE, INPUT_PULLUP);
  pinMode(PIN_BTN_PANIC, INPUT_PULLUP);
}

void buttonsUpdate(){
  bool pressed, released;

  updateButton(bMode, pressed, released);
  if (released && modeGet() != MODE_HIGH_ALERT){
    if (millis() - bMode.pressStart < MODE_SHORT_MAX){
      modeSet(modeIsStealth() ? MODE_STANDBY : MODE_STEALTH, SRC_MODE_BTN);
    }
  }

  updateButton(bPanic, pressed, released);

  // High alert: tap the panic button TAP_COUNT times within TAP_WINDOW_MS,
  // or hold it for PANIC_HOLD_MS (works even if your hands are shaking).
  if (pressed && modeGet() != MODE_HIGH_ALERT){
    if (registerTap(millis())){
      bPanic.longFired = true;
      modeSet(MODE_HIGH_ALERT, SRC_PANIC_BTN);
    }
  }

  if (bPanic.stable && !bPanic.longFired && modeGet() != MODE_HIGH_ALERT){
    if (millis() - bPanic.pressStart >= PANIC_HOLD_MS){
      bPanic.longFired = true;
      tapN = 0;
      modeSet(MODE_HIGH_ALERT, SRC_PANIC_BTN);
    }
  }

  if (bPanic.stable && !bPanic.longFired && modeGet() == MODE_HIGH_ALERT){
    if (millis() - bPanic.pressStart >= CANCEL_HOLD_MS){
      bPanic.longFired = true;
      tapN = 0;
      modeSet(modeIsStealth() ? MODE_STEALTH : MODE_STANDBY, SRC_PANIC_BTN);
    }
  }
}