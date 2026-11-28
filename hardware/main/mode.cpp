#include "mode.h"
#include "led.h"
#include "ble.h"

static Mode current = MODE_STANDBY;
static bool stealth = false;
static uint8_t seq = 0;

void modesInit() {
  modeSet(MODE_STANDBY, SRC_BOOT);
}

void modeSet(Mode m, Source src) {
  if (m == MODE_STEALTH) stealth = true;
  if (m == MODE_STANDBY) stealth = false;
  current = m;
  seq++;

  ledsShow(current, stealth);
  Serial.printf("Mode=%d stealth=%d src=%d seq=%d\n", current, stealth, src, seq);

  bool notify = (src == SRC_MODE_BTN || src == SRC_PANIC_BTN); // notifying app button mode changes
  bleSendStatus(current, stealth, src, seq, notify);
}

Mode modeGet() {return current;}
bool modeIsStealth() {return stealth;}