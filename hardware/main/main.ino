#include "config.h"
#include "mode.h"
#include "led.h"
#include "button.h"
#include "ble.h"

void setup() {
  Serial.begin(115200);
  ledsInit();
  buttonsInit();
  bleInit();
  modesInit();
  Serial.println("Setup running");
}

void loop() {
  buttonsUpdate();
}