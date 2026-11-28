# Grabbit — Discreet Wearable Evidence Logger & Legal Companion

> Inspired by Judy Hopps' carrot pen: a discreet hair claw clip prototype that captures tamper-resistant audio, video, and GPS evidence on trigger and attaches jurisdiction-specific legal & survivor care resources via **Gemini** and **Nimble WebRouter**.

---

## System Architecture

1. **Hardware & Wearable Layer (`firmware/`)**
   - **Wearable Unit**: Hair claw clip + Wireless Influencer Mic Transmitter.
   - **Control Hub (`firmware/grabbit_esp32/grabbit_esp32.ino`)**: ESP32 microcontroller with tactile push button (`GPIO 13`), Green/Red RGB status LED (`GPIO 25/26/27`) with **Stealth Mode**, and coin vibration motor (`GPIO 14`) for tactile confirmation buzz.
   - **Edge Gateway Sensors**: Wireless Mic Receiver + Logitech USB Webcam connected to your laptop/phone (plus built-in **Virtual ESP32 Digital Twin** when no physical ESP32 is connected).

2. **Edge & Cloud Backend (`backend/`)**
   - **Ephemeral Standby Buffer**: Holds rolling 6-second audio chunks strictly in RAM (`STANDBY_BUFFER_CHUNKS`), overwriting continuously with `0 B` saved to disk unless triggered.
   - **Gemini Role 1 — Real-Time Contextual Trigger Detection**: Evaluates rolling audio chunks (`gemini-3.5-flash-lite` by default) via the `google-genai` Interactions API for custom safe-words and semantic non-consent/distress cues.
   - **Gemini Role 2 — Activity Calibration**: Logs non-emergency near-misses across contexts (`concert`, `party`, `movie`, `workout`) and tunes sensitivity & exclusions (`gemini-4-hydrogen`).
   - **Nimble WebRouter + Gemini — Post-Incident Legal Packet**: Uses `WebRouter` (`router.search()` + `router.extract(format="markdown")`) with live GPS coordinates to pull local recording consent laws, SANE hospital intake centres, crisis hotlines, and admissibility guidelines.
   - **Evidence Vault**: Stores audio/video, live GPS trail, and cryptographic **SHA-256** manifests (`audio_sha256`, `video_sha256`, `manifest_sha256`) locally in `backend/data/vault/` with optional **Supabase** cloud sync.

3. **Companion Web App (`frontend/`)**
   - Designed with a calm **pastel purple & butter-yellow big minimalistic interface** across three views:
     - **Live Guard**: Hardware digital twin, LED/Stealth/Haptic controls, live browser mic + Logitech webcam bridge, Voice Cue simulator, and Live GPS radar.
     - **Calibration Studio**: Custom safe-words, exclusion list, sensitivity slider, near-miss log, and one-click Gemini calibration.
     - **Evidence Vault & Legal Packet**: Synchronized audio/video playback, SHA-256 integrity verifier, AI transcript with highlighted non-consent cues, and the WebRouter Jurisdiction Legal Packet.

---

## Quick Start

### 1. Configure Environment
Copy `.env.example` to `.env` in the repo root and add your keys:
```bash
cp .env.example .env
```
- `GEMINI_API_KEY`: Enables live Gemini audio trigger detection, calibration, and legal synthesis (offline heuristic mode runs automatically when unset).
- `NIMBLE_API_KEY` / `TAVILY_API_KEY` / `EXA_API_KEY`: Optional provider keys for Nimble WebRouter live web extraction (waterloo/ontario baseline cache is built-in as fallback).
- `ESP32_BASE_URL`: Optional `http://<ESP32_IP>` after flashing `firmware/grabbit_esp32/grabbit_esp32.ino`.

### 2. Start the Backend Gateway (Port 8000)
```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

### 3. Start the Companion Web App (Port 5173)
```powershell
cd frontend
npm run dev
```
Open `http://localhost:5173` in Chrome/Edge to use the Live Guard dashboard, connect your Wireless Mic + Logitech Webcam, test voice cues, and inspect SHA-256 verified legal packets.

With the Live Guard microphone armed, the browser runs the Edge Impulse model from `grabbit-wasm-v2-impulse-#2.zip` locally. A sound window is classified only after a sudden volume spike sustained for at least 120 ms, about 12 dB above the recent background and at least −15 dBFS. High Alert requires `screams` to be the top prediction with at least 90% confidence. Microphone access requires localhost or HTTPS.

### 4. Run Backend Tests
```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest tests\test_api.py -v
```
