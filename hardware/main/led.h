#pragma once
#include "mode.h"

void ledsInit();
void ledsShow(Mode m, bool stealth);  // green: standby, red: high alert, off:stealth