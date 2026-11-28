#pragma once
#include <Arduino.h>

enum Mode : uint8_t {MODE_STEALTH = 0, MODE_STANDBY = 1, MODE_HIGH_ALERT = 2};
enum Source : uint8_t {SRC_BOOT = 0, SRC_MODE_BTN = 1, SRC_PANIC_BTN = 2, SRC_APP = 3};

void modesInit();
void modeSet(Mode m, Source src);
Mode modeGet();
bool modeIsStealth();