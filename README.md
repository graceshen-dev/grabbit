<div align="left">

# 🐰🥕 GRABBIT 🥕🐰

**Discreet Wearable Evidence Logger and Legal Companion**

*Inspired by Judy Hopps' carrot pen: an everyday hair claw clip prototype that captures tamper-resistant audio, video, and GPS evidence on trigger and attaches jurisdiction-specific legal and survivor care guidance.*

Team project built at HerHacks (1st Place). Forked from lindaeq/grabbit with commit emails corrected.

' 🔵 Hardware: ESP32 + BLE` • `🟣 AI: Edge Impulse + Gemini` • `🟠 Backend: FastAPI + Firebase`

[System Architecture](#system-architecture) • [BLE State Protocol](#ble-state-protocol) • [Quick Start](#quick-start) • [Testing](#testing)

</div>

<img width="3308" height="2480" alt="image" src="https://github.com/user-attachments/assets/242b0f94-de5a-401f-8244-b6423f7f99ff" />
<img width="1170" height="1560" alt="image" src="https://github.com/user-attachments/assets/90706299-2750-447b-b27c-2eb7951cc71d" />
<img width="1170" height="878" alt="image" src="https://github.com/user-attachments/assets/25ba5e5a-fd35-4844-ae85-09a54f573b86" />

---

> [!IMPORTANT]
> **Privacy-First Standby Design:** While in Standby Mode, Grabbit holds a rolling 6-second audio buffer strictly in volatile RAM (`STANDBY_BUFFER_CHUNKS`), continuously overwriting data so `0 B` is written to disk unless an explicit physical or acoustic trigger occurs.

## Overview

Most personal safety devices focus solely on live SOS alerts or physical deterrence, leaving survivors without verifiable documentation afterward. Grabbit bridges that gap by combining a discreet wearable hair claw clip with local acoustic threat detection, cryptographic hashing, and automated legal synthesis.

~~~text
+-----------------------------------------------------------------------------+

| 1. WEARABLE & HARDWARE LAYER                                                |
|                                                                             |
|  [ Hair Claw Clip + Wireless Mic ] ---> [ USB-C Dock / Edge Gateway ]       |
|                                                                             |
|  [ ESP32 Breadboard Hub ] <=== BLE / HTTP ===> [ Companion Web App ]        |
|    |-- Mode Button (GPIO 32) + Panic Button (GPIO 33)                       |
|    +-- Green / Red Status LEDs (GPIO 26 / 27, dark in Stealth Mode)         |
+-----------------------------------------------------------------------------+
                                      |
                                      v
+-----------------------------------------------------------------------------+

| 2. EDGE AI & CLOUD INTELLIGENCE LAYER                                       |
|                                                                             |
|  [ Edge Impulse (Local) ]  ---> Triggers High Alert on qualifying screams   |
|  [ Gemini Role 1 ]         ---> Evaluates safe-words & non-consent cues     |
|  [ Gemini Role 2 ]         ---> Tunes sensitivity via near-miss logs        |
|  [ Nimble WebRouter ]      ---> Pulls GPS-specific laws & SANE resources    |
+-----------------------------------------------------------------------------+
                                      |
                                      v
+-----------------------------------------------------------------------------+

| 3. TAMPER-RESISTANT EVIDENCE VAULT                                          |
|                                                                             |
|  [ Synchronized Audio/Video ] + [ GPS Trail ] + [ SHA-256 Manifests ]       |
+-----------------------------------------------------------------------------+
~~~

---

## System Architecture

| Layer | Directory | Core Components | Key Capabilities |
| :--- | :--- | :--- | :--- |
| **Wearable & Control Hub** | `firmware/` | Hair claw clip, wireless mic transmitter, ESP32 (`hardware/main`), green/red LEDs, mode + panic buttons | Panic button trigger over Bluetooth, Stealth Mode (LEDs dark), plus a built-in **Virtual ESP32 Digital Twin** |
| **Edge & Cloud Backend** | `backend/` | FastAPI, Edge Impulse classifier, Gemini API (`google-genai`), Nimble WebRouter, Supabase | Ephemeral RAM buffer, non-verbal threat detection, contextual safe-word analysis, and cryptographic SHA-256 manifests |
| **Companion Web App** | `frontend/` | React / Vite minimalistic pastel purple and butter-yellow interface | Live Guard radar, browser mic and Logitech webcam bridge, Calibration Studio, and Evidence Vault viewer |

### Dual-Tier AI Pipeline

* **Local Acoustic Threat Detection (Edge Impulse):** The companion browser runs the WASM model with the Live Guard mic armed. High Alert requires a volume spike of about 12 dB above background and at least −15 dBFS for 120 ms, followed by a top `screams` prediction at 90% confidence or higher.
* **Contextual Trigger & Calibration (Gemini API):** Evaluates rolling audio chunks (`gemini-3.5-flash-lite`) for custom safe-words and semantic non-consent phrases, while logging everyday near-misses (`concert`, `party`, `movie`, `workout`) to refine sensitivity (`gemini-4-hydrogen`).
* **Jurisdiction Legal Synthesis (Nimble WebRouter + Gemini):** Queries `router.search()` and `router.extract(format="markdown")` using live GPS coordinates to attach local recording consent laws, SANE hospital intake locations, crisis hotlines, and evidence admissibility guidelines.

---

## BLE State Protocol

Hardware state transitions between the ESP32 and Companion App use a compact 4-byte packet (`[mode, stealth, source, seq]`):

| Byte | Field | Values |
| :--- | :--- | :--- |
| `0` | **Mode** | `0` = Stealth-Off, `1` = Standby (Listening), `2` = High Alert (Recording) |
| `1` | **Stealth Flag** | `0` = LEDs on, `1` = LEDs dark |
| `2` | **Source** | `0` = Boot, `1` = MODE button, `2` = PANIC button, `3` = App / Edge AI |
| `3` | **Sequence** | Rolling `0-255` counter incrementing on each state transition |

~~~text
02 00 02 05  ->  High Alert, LEDs active, triggered by PANIC button (change #5)
02 01 02 06  ->  High Alert triggered silently while in Stealth Mode (change #6)
01 00 01 07  ->  Returned to Standby via MODE button (change #7)
~~~

---

## Quick Start

### 1. Configure Environment Variables

Copy `.env.example` to `.env` in the repository root and configure your keys:

~~~bash
cp .env.example .env
~~~

<details>
<summary><strong>View Supported Environment Variables</strong></summary>

| Variable | Required | Description |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Recommended | Enables live Gemini audio trigger detection, calibration, and legal synthesis (falls back to offline heuristic mode when unset). |
| `NIMBLE_API_KEY` | Optional | Enables live web extraction via Nimble WebRouter (includes a built-in Waterloo/Ontario baseline cache as fallback). |
| `TAVILY_API_KEY` / `EXA_API_KEY` | Optional | Alternative search/extract provider keys supported by WebRouter. |
| `ESP32_BASE_URL` | Optional | Set to `http://<ESP32_IP>` after flashing `firmware/grabbit_esp32/grabbit_esp32.ino`. |

</details>

### 2. Launch the Backend Gateway (Port `8000`)

~~~powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
~~~

### 3. Launch the Companion Web App (Port `5173`)

~~~powershell
cd frontend
npm run dev
~~~

> [!TIP]
> Open `http://localhost:5173` in **Google Chrome** or **Microsoft Edge** to enable Web Bluetooth pairing with your ESP32 alongside live wireless microphone and Logitech webcam capture.

---

## Testing

Verify the API endpoints, ephemeral buffer rules, SHA-256 manifest generation, and legal packet synthesis with `pytest`:

~~~powershell
cd backend
.\.venv\Scripts\python.exe -m pytest tests\test_api.py -v
~~~

---

## SafetyClip over Bluetooth (`hardware/main`)

The ESP32 firmware in `hardware/main/` advertises as **`SafetyClip`** over Bluetooth LE (UUIDs in `hardware/main/config.h`).

- **Clip → app:** button presses notify a 4-byte packet `[mode, stealth, source, seq]` (mode 0 stealth · 1 standby · 2 high alert; source 1 mode button · 2 panic button). Tap the panic button 3 times within 2 s (or hold it 1.5 s) for High Alert, hold 3 s to cancel; tap the mode button to toggle stealth.
- **App → clip:** triggering, stopping, or toggling stealth in the app writes the matching mode byte, so the clip's LEDs stay in sync.

The backend starts `backend/app/ble_bridge.py` automatically and the app shows the link under **Settings → Clip hardware** (and the Bluetooth icon in the header). If macOS blocks Bluetooth for the process running the backend, double-click **`Start Clip Bluetooth.command`** in the repo root (it opens Terminal) and click **Allow** when asked. To turn the bridge off, set `BLE_ENABLED=false` in `.env`.
