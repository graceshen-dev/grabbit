#pragma once
#include "mode.h"

void bleInit();
bool bleIsConnected();
// packet format: [mode, stealth, source, seq]
void bleSendStatus(Mode m, bool stealth, Source src, uint8_t seq, bool notify);