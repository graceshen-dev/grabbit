from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal, Optional
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .audio_video_bridge import bridge
from .config import settings
from .gemini_service import gemini_service
from .hardware_sync import hardware_manager
from .models import AlertState, TriggerConfig
from .firebase_store import firebase_status
from .geocode import reverse_geocode
from .vault import vault
from .webrouter_legal import generate_legal_packet


class ConnectionHub:
    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self.clients.discard(ws)

    async def broadcast(self, message: dict) -> None:
        dead: list[WebSocket] = []
        for ws in list(self.clients):
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


ws_hub = ConnectionHub()


async def _supervise_ble_bridge(stop: asyncio.Event) -> None:
    """Keep `python -m app.ble_bridge` running; restart it if it exits or crashes."""
    import sys

    backend_dir = Path(__file__).resolve().parents[1]
    delay = 2.0
    crashes = 0
    while not stop.is_set():
        hardware_manager.status.ble_state = "starting"
        proc = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "app.ble_bridge", cwd=str(backend_dir),
            env={**os.environ, "GRABBIT_BLE_NAME": settings.ble_device_name},
        )
        _ble_proc["proc"] = proc
        stopper = asyncio.create_task(stop.wait())
        waiter = asyncio.create_task(proc.wait())
        await asyncio.wait({stopper, waiter}, return_when=asyncio.FIRST_COMPLETED)
        if stop.is_set():
            if proc.returncode is None:
                proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), 3)
                except asyncio.TimeoutError:
                    proc.kill()
            break
        stopper.cancel()
        code = proc.returncode
        killed_by_macos = code in (-6, 134)  # SIGABRT: process not allowed to use Bluetooth
        crashes = crashes + 1 if killed_by_macos else 0
        if crashes >= 2:
            hardware_manager.status.ble_state = "error"
            hardware_manager.status.ble_error = BLE_PERMISSION_HELP
            await ws_hub.broadcast({"type": "hardware_status", "hardware": hardware_manager.status.model_dump()})
            return  # stop retrying; the user can run the bridge from Terminal instead
        hardware_manager.status.ble_state = "error"
        hardware_manager.status.ble_error = f"Bluetooth bridge exited ({code}); restarting."
        await ws_hub.broadcast({"type": "hardware_status", "hardware": hardware_manager.status.model_dump()})
        await asyncio.sleep(delay)
        delay = min(delay * 2, 30.0)


_ble_proc: dict = {}
BLE_PERMISSION_HELP = (
    "macOS won't let this app use Bluetooth. Double-click 'Start Clip Bluetooth.command' in the "
    "grabbit folder (opens Terminal) and click Allow when asked."
)


@asynccontextmanager
async def lifespan(_: FastAPI):
    hardware_manager.set_broadcaster(ws_hub.broadcast)
    bridge.start_optional_local_devices()
    stop = asyncio.Event()
    ble_task = asyncio.create_task(_supervise_ble_bridge(stop)) if settings.ble_enabled else None
    yield
    stop.set()
    if ble_task:
        try:
            await asyncio.wait_for(ble_task, 5)
        except Exception:
            pass


app = FastAPI(
    title="Grabbit Safety & Evidence Gateway",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class Esp32ConfigRequest(BaseModel):
    esp32_base_url: str = ""


class Esp32EventRequest(BaseModel):
    mode: Optional[str] = None
    state: Optional[AlertState] = None
    stealth: Optional[bool] = None
    source: str = "esp32"


class TriggerRequest(BaseModel):
    reason: str = "Manual tactile high-alert activation"
    source: str = "manual_button"
    confidence: float = Field(default=1.0, ge=0, le=1)


class StealthRequest(BaseModel):
    enabled: bool


class SensorsRequest(BaseModel):
    mic_connected: Optional[bool] = None
    webcam_connected: Optional[bool] = None
    mic_source: Optional[str] = None
    webcam_source: Optional[str] = None


class GpsRequest(BaseModel):
    lat: float
    lon: float
    accuracy_m: float = 8.0
    jurisdiction: str = ""


class SimulateCueRequest(BaseModel):
    utterance: str


class NearMissLabelRequest(BaseModel):
    user_label: Literal["false_alarm", "valid_test", "unreviewed"]


@app.get("/api/health")
async def health():
    return {
        "ok": True,
        "service": "grabbit-gateway",
        "has_gemini_key": settings.has_gemini_key,
        "trigger_model": settings.grabbit_trigger_model,
        "analysis_model": settings.grabbit_analysis_model,
        "has_supabase": settings.has_supabase,
        "firebase": firebase_status(),
        "incident_count": len(vault.list_incidents()),
    }


@app.get("/api/gemini/check")
async def gemini_check():
    """Live connection test: pings each configured model and reports the real error, if any."""
    import asyncio as _asyncio
    from google import genai as _genai

    if not settings.has_gemini_key:
        return {"key_set": False, "message": "No GEMINI_API_KEY in .env (or it's still the placeholder)."}

    from google.genai import types as _types

    client = _genai.Client(api_key=settings.gemini_api_key.strip(), http_options=_types.HttpOptions(timeout=25_000))

    def ping(model: str) -> dict:
        from .gemini_service import call_with_deadline

        try:
            res = call_with_deadline(client.interactions.create, 20, model=model, input="Reply with the single word OK.")
            return {"model": model, "ok": True, "reply": (res.output_text or "").strip()[:40]}
        except TimeoutError:
            return {"model": model, "ok": False, "error": "No reply within 20s (model overloaded or slow). The app falls back to the fast model."}
        except Exception as exc:  # surface the real reason (bad key, unknown model, quota...)
            return {"model": model, "ok": False, "error": str(exc)[:300]}

    def available() -> list[str]:
        try:
            return sorted(
                m.name.replace("models/", "")
                for m in client.models.list()
                if "gemini" in (m.name or "")
            )[:40]
        except Exception as exc:
            return [f"(couldn't list models: {str(exc)[:160]})"]

    trigger, analysis, models = await _asyncio.gather(
        _asyncio.to_thread(ping, settings.grabbit_trigger_model),
        _asyncio.to_thread(ping, settings.grabbit_analysis_model),
        _asyncio.to_thread(available),
    )
    return {"key_set": True, "trigger_model": trigger, "analysis_model": analysis, "available_models": models}


@app.get("/api/state")
async def get_full_state():
    if bridge.current_place is None:
        gps = bridge.current_gps
        bridge.current_place = await reverse_geocode(gps.lat, gps.lon)
    return {
        "hardware": hardware_manager.status,
        "gps": bridge.current_gps,
        "place": bridge.current_place,
        "standby_buffer": bridge.get_buffer_status(),
        "trigger_config": vault.load_config(),
        "active_incident_id": bridge.active_incident_id,
    }


@app.get("/api/hardware/status")
async def hardware_status():
    if hardware_manager.status.esp32_base_url:
        await hardware_manager.poll_physical_esp32()
    return hardware_manager.status


@app.post("/api/hardware/esp32-config")
async def configure_esp32(req: Esp32ConfigRequest):
    return await hardware_manager.configure_esp32_url(req.esp32_base_url)


class BleStatusRequest(BaseModel):
    state: Literal["off", "starting", "scanning", "connecting", "connected", "error"]
    device: str = ""
    error: str = ""
    last_packet: str = ""


@app.post("/api/ble/status")
async def ble_status(req: BleStatusRequest):
    st = hardware_manager.status
    changed = (st.ble_state, st.ble_last_packet) != (req.state, req.last_packet or st.ble_last_packet)
    st.ble_state = req.state
    st.ble_device = req.device or st.ble_device
    st.ble_error = req.error if req.state == "error" else ""
    if req.last_packet:
        st.ble_last_packet = req.last_packet
    st.esp32_connected = req.state == "connected"
    st.esp32_mode = "PHYSICAL" if req.state == "connected" else ("PHYSICAL" if st.esp32_base_url else "DIGITAL_TWIN")
    if changed:
        await ws_hub.broadcast({"type": "hardware_status", "hardware": st.model_dump()})
    return st


@app.post("/api/hardware/esp32-event")
async def esp32_event(req: Esp32EventRequest):
    normalized_mode = (req.mode or "").strip().lower().replace("_", "-")

    if normalized_mode == "stealth":
        next_stealth = True if req.stealth is None else req.stealth
        await hardware_manager.set_stealth(next_stealth, source=req.source)
        return hardware_manager.status

    if req.stealth is not None:
        await hardware_manager.set_stealth(req.stealth, source=req.source)

    target_state: Optional[AlertState] = req.state
    if normalized_mode in {"high-alert", "highalert", "alert"}:
        target_state = AlertState.HIGH_ALERT
    elif normalized_mode == "standby":
        target_state = AlertState.STANDBY

    if target_state == AlertState.HIGH_ALERT:
        if hardware_manager.status.state != AlertState.HIGH_ALERT:
            inc = await bridge.activate_high_alert(
                trigger_source=req.source,
                trigger_reason=(
                    "Panic button held on the clip" if "panic" in req.source else "High alert from the clip"
                ),
                matched_cue="ESP32_HIGH_ALERT",
                confidence=1.0,
            )
            await ws_hub.broadcast({"type": "incident_created", "incident": inc.model_dump()})
    elif target_state == AlertState.STANDBY:
        closed = await bridge.return_to_standby(source=req.source)
        if closed:
            await ws_hub.broadcast({"type": "incident_updated", "incident": closed.model_dump()})

    return hardware_manager.status


@app.post("/api/hardware/trigger")
async def trigger_high_alert(req: TriggerRequest):
    is_sound_detection = req.source == "edge_impulse"
    if is_sound_detection and req.reason != "screams":
        raise HTTPException(status_code=422, detail="Unsupported High Alert sound")

    if hardware_manager.status.state == AlertState.HIGH_ALERT and bridge.active_incident_id:
        existing = vault.get_incident(bridge.active_incident_id)
        return {"hardware": hardware_manager.status, "incident": existing}

    inc = await bridge.activate_high_alert(
        trigger_source=req.source,
        trigger_reason=f"Edge Impulse sound detection ({req.reason})" if is_sound_detection else req.reason,
        matched_cue=req.reason if is_sound_detection else "MANUAL_TRIGGER",
        confidence=req.confidence if is_sound_detection else 1.0,
    )
    await ws_hub.broadcast({"type": "incident_created", "incident": inc.model_dump()})
    return {"hardware": hardware_manager.status, "incident": inc}


@app.post("/api/hardware/standby")
async def switch_to_standby():
    closed = await bridge.return_to_standby(source="companion_app")
    if closed:
        await ws_hub.broadcast({"type": "incident_updated", "incident": closed.model_dump()})
    return {"hardware": hardware_manager.status, "closed_incident": closed}


@app.post("/api/hardware/stealth")
async def set_stealth(req: StealthRequest):
    return await hardware_manager.set_stealth(req.enabled)


@app.post("/api/hardware/sensors")
async def update_sensors(req: SensorsRequest):
    return await hardware_manager.update_sensors(
        mic_connected=req.mic_connected,
        webcam_connected=req.webcam_connected,
        mic_source=req.mic_source,
        webcam_source=req.webcam_source,
    )


@app.post("/api/gps")
async def update_gps(req: GpsRequest):
    place = await reverse_geocode(req.lat, req.lon)
    jurisdiction = req.jurisdiction or (place or {}).get("jurisdiction", "")
    point = bridge.update_gps(req.lat, req.lon, req.accuracy_m, jurisdiction)
    bridge.current_place = place
    await ws_hub.broadcast({"type": "gps_update", "gps": point.model_dump(), "place": place})
    return point


@app.post("/api/audio/standby-chunk")
async def ingest_standby_chunk(
    file: UploadFile = File(...),
    transcript_hint: str = Form(default=""),
):
    data = await file.read()
    mime = file.content_type or "audio/wav"
    evaluation, incident = await bridge.ingest_standby_audio(
        audio_bytes=data,
        mime_type=mime,
        fallback_transcript=transcript_hint,
    )
    buf_status = bridge.get_buffer_status()
    await ws_hub.broadcast(
        {
            "type": "standby_eval",
            "evaluation": evaluation.model_dump(),
            "standby_buffer": buf_status.model_dump(),
        }
    )
    if incident:
        await ws_hub.broadcast({"type": "incident_created", "incident": incident.model_dump()})
    return {
        "evaluation": evaluation,
        "incident": incident,
        "standby_buffer": buf_status,
        "hardware": hardware_manager.status,
    }


@app.post("/api/audio/simulate-cue")
async def simulate_voice_cue(req: SimulateCueRequest):
    evaluation, incident = await bridge.evaluate_simulated_utterance(req.utterance)
    buf_status = bridge.get_buffer_status()
    await ws_hub.broadcast(
        {
            "type": "standby_eval",
            "evaluation": evaluation.model_dump(),
            "standby_buffer": buf_status.model_dump(),
        }
    )
    if incident:
        await ws_hub.broadcast({"type": "incident_created", "incident": incident.model_dump()})
    return {
        "evaluation": evaluation,
        "incident": incident,
        "standby_buffer": buf_status,
        "hardware": hardware_manager.status,
    }


@app.get("/api/calibration/config")
async def get_trigger_config():
    return vault.load_config()


@app.put("/api/calibration/config")
async def update_trigger_config(cfg: TriggerConfig):
    saved = vault.save_config(cfg)
    await ws_hub.broadcast({"type": "config_updated", "trigger_config": saved.model_dump()})
    return saved


@app.get("/api/calibration/near-misses")
async def list_near_misses():
    return vault.list_near_misses()


@app.post("/api/calibration/near-misses/{log_id}/label")
async def label_near_miss(log_id: str, req: NearMissLabelRequest):
    updated = vault.update_near_miss_label(log_id, req.user_label)
    if not updated:
        raise HTTPException(status_code=404, detail="Near-miss log not found")
    return updated


@app.post("/api/calibration/analyze")
async def analyze_calibration():
    cfg = vault.load_config()
    logs = vault.list_near_misses()
    return gemini_service.run_activity_calibration(logs, cfg)


@app.get("/api/incidents")
async def list_incidents():
    return vault.list_incidents()


@app.get("/api/incidents/{incident_id}")
async def get_incident(incident_id: str):
    rec = vault.get_incident(incident_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Incident not found")
    return rec


@app.post("/api/incidents/{incident_id}/media")
async def upload_incident_media(
    incident_id: str,
    kind: Literal["audio", "video"] = Form(...),
    file: UploadFile = File(...),
):
    data = await file.read()
    updated = await bridge.attach_incident_media(
        incident_id=incident_id,
        media_kind=kind,
        filename=file.filename or f"capture_{kind}.webm",
        data=data,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Incident not found")
    await ws_hub.broadcast({"type": "incident_updated", "incident": updated.model_dump()})
    return updated


@app.post("/api/incidents/{incident_id}/analyze")
async def analyze_incident(incident_id: str):
    rec = await bridge.reanalyze_incident(incident_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Incident not found")
    return rec


@app.get("/api/incidents/{incident_id}/verify")
async def verify_incident_integrity(incident_id: str):
    res = vault.verify_incident(incident_id)
    if not res:
        raise HTTPException(status_code=404, detail="Incident not found")
    return res


_nearby_cache: dict[tuple[float, float], tuple[float, object]] = {}


@app.get("/api/legal/nearby")
async def legal_nearby(refresh: bool = False):
    """Jurisdiction rules + nearby support for where the device is now (cached ~1 km / 30 min)."""
    import time as _time

    gps = bridge.current_gps
    key = (round(gps.lat, 2), round(gps.lon, 2))
    hit = _nearby_cache.get(key)
    if hit and not refresh and _time.time() - hit[0] < 1800:
        return hit[1]
    packet = await generate_legal_packet(gps.lat, gps.lon, gps.jurisdiction)
    _nearby_cache[key] = (_time.time(), packet)
    return packet


@app.post("/api/incidents/{incident_id}/legal-packet")
async def refresh_legal_packet(incident_id: str):
    rec = vault.get_incident(incident_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Incident not found")
    gps = rec.gps_trail[-1] if rec.gps_trail else bridge.current_gps
    packet = await generate_legal_packet(gps.lat, gps.lon, gps.jurisdiction)
    rec.legal_packet = packet
    saved = vault.save_incident(rec)
    await ws_hub.broadcast({"type": "incident_updated", "incident": saved.model_dump()})
    return saved


@app.get("/api/media/{filename}")
async def serve_media(filename: str):
    safe_name = Path(filename).name
    target = vault.media_dir / safe_name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Media file not found")
    return FileResponse(target)


@app.websocket("/ws/live")
async def live_websocket(ws: WebSocket):
    await ws_hub.connect(ws)
    try:
        await ws.send_json(
            {
                "type": "snapshot",
                "hardware": hardware_manager.status.model_dump(),
                "gps": bridge.current_gps.model_dump(),
                "standby_buffer": bridge.get_buffer_status().model_dump(),
                "trigger_config": vault.load_config().model_dump(),
                "active_incident_id": bridge.active_incident_id,
            }
        )
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        ws_hub.disconnect(ws)
    except Exception:
        ws_hub.disconnect(ws)
