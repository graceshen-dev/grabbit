# Grabbit Hardware & Breadboard Guide (Phase 1)

## Hardware Behavior Modes
| Mode | RGB LED | Vibration Motor | Influencer USB-C Mic | Logitech USB Camera | Alerts / Messages |
|---|---|---|---|---|---|
| **Stealth** | **OFF** (No glow) | **OFF** (No vibration) | Follows active state | Follows active state | Silent |
| **Standby** | **GREEN** (unless Stealth) | 1 confirmation buzz (unless Stealth) | **ON** (listening for trigger words) | **OFF** | None |
| **High Alert** | **RED** (unless Stealth) | **Vibrating** (unless Stealth) | **ON** (recording) | **ON** (recording) | Dispatches alert messages + seals Vault |

## ESP32 Pinout & Breadboard Wiring

| Component | ESP32 Pin | Wiring Notes |
|---|---|---|
| Main Tactile Button | `GPIO 13` | To `GND`. Short press (`<700ms`): `STANDBY` ↔ `HIGH_ALERT`. Long press (`>=700ms`): toggle `STEALTH`. |
| Dedicated Stealth Button (Optional) | `GPIO 12` | To `GND`. Toggles `STEALTH` immediately. |
| RGB LED — Red / Green / Blue | `GPIO 25 / 26 / 27` | Through `220 Ω` resistors to LED anodes; Common Cathode to `GND`. |
| Coin Vibration Motor | `GPIO 14` | `GPIO 14` -> `1 kΩ` -> NPN Base; Emitter -> `GND`; Collector -> Motor `-`; Motor `+` -> `3.3V`/`5V` with flyback diode across motor terminals. |

## Testing ESP32 Events Directly
```bash
curl -X POST http://127.0.0.1:8000/api/hardware/esp32-event -H "Content-Type: application/json" -d '{"mode":"standby"}'
curl -X POST http://127.0.0.1:8000/api/hardware/esp32-event -H "Content-Type: application/json" -d '{"mode":"high-alert"}'
curl -X POST http://127.0.0.1:8000/api/hardware/esp32-event -H "Content-Type: application/json" -d '{"mode":"stealth"}'
```
