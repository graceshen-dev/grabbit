#include "led.h"
#include "config.h"

void ledsInit(){
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_LED_RED, OUTPUT);
  // quick test in startup
  digitalWrite(PIN_LED_GREEN, HIGH);
  delay(300);
  digitalWrite(PIN_LED_GREEN, LOW);
  
  digitalWrite(PIN_LED_RED, HIGH);
  delay(300);
  digitalWrite(PIN_LED_RED, LOW);
}

void ledsShow(Mode m, bool stealth) {
  if (stealth){
    digitalWrite(PIN_LED_GREEN, LOW);
    digitalWrite(PIN_LED_RED, LOW);
    return;
  }
  digitalWrite(PIN_LED_GREEN, m == MODE_STANDBY);
  digitalWrite(PIN_LED_RED, m == MODE_HIGH_ALERT);
}