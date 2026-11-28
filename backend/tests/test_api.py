from __future__ import annotations

from pathlib import Path
from fastapi.testclient import TestClient

from app import webrouter_legal
from app.audio_video_bridge import bridge, synthesize_demo_wav
from app.hardware_sync import hardware_manager
from app.main import app
from app.models import AlertState
from app.vault import vault


def _isolate_vault(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(vault, "vault_dir", tmp_path)
    monkeypatch.setattr(vault, "media_dir", tmp_path / "media")
    vault.media_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(vault, "incidents_path", tmp_path / "incidents.json")
    monkeypatch.setattr(vault, "nearmiss_path", tmp_path / "near_misses.json")
    monkeypatch.setattr(vault, "config_path", tmp_path / "trigger_config.json")
    # Keep tests offline: no WebRouter search or geocoding calls.
    monkeypatch.setattr(
        webrouter_legal,
        "research_jurisdiction",
        lambda ctx: {"providers": ["baseline_cache"], "queries": [], "hits": []},
    )

    async def _no_geocode(lat, lon):
        return None

    monkeypatch.setattr(webrouter_legal, "reverse_geocode", _no_geocode)
    hardware_manager.status.state = AlertState.STANDBY
    hardware_manager.status.stealth_mode = False
    hardware_manager.status.led_color = "GREEN"
    hardware_manager.status.mic_on = True
    hardware_manager.status.camera_on = False
    hardware_manager.status.vibrating = False
    hardware_manager.status.haptic_active = False
    bridge._active_incident_id = None


def test_only_edge_impulse_screams_use_high_alert_path(tmp_path: Path, monkeypatch):
    _isolate_vault(tmp_path, monkeypatch)

    with TestClient(app) as client:
        for label in ("ambient talking", "glass breaking", "gunshots", "unknown"):
            ignored = client.post("/api/hardware/trigger", json={"reason": label, "source": "edge_impulse"})
            assert ignored.status_code == 422
        assert client.get("/api/state").json()["hardware"]["state"] == "STANDBY"

        payload = {"reason": "screams", "source": "edge_impulse", "confidence": 0.85}
        response = client.post("/api/hardware/trigger", json=payload)
        assert response.status_code == 200
        alert = response.json()
        assert alert["hardware"]["state"] == "HIGH_ALERT"
        assert alert["hardware"]["camera_on"] is True
        assert alert["hardware"]["mic_on"] is True
        assert alert["incident"]["matched_cue"] == "screams"
        assert alert["incident"]["confidence"] == 0.85
        assert alert["incident"]["trigger_source"] == "edge_impulse"
        assert not alert["incident"]["transcript_cues"]
        duplicate = client.post("/api/hardware/trigger", json=payload)
        assert duplicate.json()["incident"]["id"] == alert["incident"]["id"]
        assert client.post("/api/hardware/standby").status_code == 200


def test_esp32_modes_stealth_standby_and_high_alert(tmp_path: Path, monkeypatch):
    _isolate_vault(tmp_path, monkeypatch)

    with TestClient(app) as client:
        # 1. Standby default: green glow, mic on, camera off
        state = client.get("/api/state").json()
        assert state["hardware"]["state"] == "STANDBY"
        assert state["hardware"]["led_color"] == "GREEN"
        assert state["hardware"]["mic_on"] is True
        assert state["hardware"]["camera_on"] is False

        # 2. ESP32 sends stealth -> no glow, no vibration (buzz is also muted)
        st = client.post("/api/hardware/esp32-event", json={"mode": "stealth"}).json()
        assert st["stealth_mode"] is True
        assert st["led_color"] == "OFF"
        assert st["vibrating"] is False
        assert st["haptic_active"] is False

        buzz_in_stealth = client.post("/api/hardware/buzz").json()
        assert buzz_in_stealth["vibrating"] is False

        # 3. ESP32 sends high-alert while stealth -> camera & mic ON, still no glow/vibration
        ha_stealth = client.post("/api/hardware/esp32-event", json={"mode": "high-alert"}).json()
        assert ha_stealth["state"] == "HIGH_ALERT"
        assert ha_stealth["camera_on"] is True
        assert ha_stealth["mic_on"] is True
        assert ha_stealth["led_color"] == "OFF"
        assert ha_stealth["vibrating"] is False

        # 4. Disable stealth while in high-alert -> red glow + vibrating
        ha_loud = client.post("/api/hardware/stealth", json={"enabled": False}).json()
        assert ha_loud["led_color"] == "RED"
        assert ha_loud["vibrating"] is True

        # Verify messages were dispatched on high-alert
        incidents = client.get("/api/incidents").json()
        assert len(incidents) == 1
        assert len(incidents[0]["dispatched_messages"]) >= 1

        # 5. ESP32 sends standby -> green glow, camera OFF, mic ON
        sb = client.post("/api/hardware/esp32-event", json={"mode": "standby"}).json()
        assert sb["state"] == "STANDBY"
        assert sb["led_color"] == "GREEN"
        assert sb["mic_on"] is True
        assert sb["camera_on"] is False


def test_standby_near_miss_calibration_and_voice_trigger(tmp_path: Path, monkeypatch):
    _isolate_vault(tmp_path, monkeypatch)

    with TestClient(app) as client:
        nm_res = client.post(
            "/api/audio/simulate-cue",
            json={"utterance": "Oh no wait, stop the song it is so good!"},
        )
        assert nm_res.status_code == 200
        assert nm_res.json()["evaluation"]["triggered"] is False
        assert nm_res.json()["hardware"]["camera_on"] is False

        cal_res = client.post("/api/calibration/analyze")
        assert cal_res.status_code == 200
        assert "recommended_sensitivity" in cal_res.json()

        trig_res = client.post(
            "/api/audio/simulate-cue",
            json={"utterance": "Stop, I said no! Let go of me."},
        )
        assert trig_res.status_code == 200
        tdata = trig_res.json()
        assert tdata["evaluation"]["triggered"] is True
        assert tdata["hardware"]["state"] == "HIGH_ALERT"
        assert tdata["hardware"]["led_color"] == "RED"
        assert tdata["hardware"]["camera_on"] is True
        assert tdata["hardware"]["vibrating"] is True
        incident = tdata["incident"]
        assert incident is not None
        assert len(incident["dispatched_messages"]) >= 1

        ver = client.get(f"/api/incidents/{incident['id']}/verify").json()
        assert ver["verified"] is True

        sb = client.post("/api/hardware/standby").json()
        assert sb["hardware"]["state"] == "STANDBY"
        assert sb["hardware"]["camera_on"] is False
        assert sb["closed_incident"]["status"] == "SECURED"


def test_multipart_audio_upload(tmp_path: Path, monkeypatch):
    _isolate_vault(tmp_path, monkeypatch)

    with TestClient(app) as client:
        wav_bytes = synthesize_demo_wav(seconds=1.0)
        res = client.post(
            "/api/audio/standby-chunk",
            files={"file": ("chunk.wav", wav_bytes, "audio/wav")},
            data={"transcript_hint": "carrot pen"},
        )
        assert res.status_code == 200
        payload = res.json()
        assert payload["evaluation"]["triggered"] is True
        assert payload["hardware"]["state"] == "HIGH_ALERT"
        client.post("/api/hardware/standby")


def test_resources_from_hits_extracts_real_phone_and_kind():
    hits = [
        {
            "title": "Sexual Assault Support Centre - Waterloo Region",
            "url": "https://example.org/sasc",
            "description": "24/7 support line 519-741-8633",
            "content": "",
            "category": "local_support",
        },
        {"title": "Recording law", "url": "https://example.org/law", "description": "", "content": "", "category": "recording_law"},
    ]
    res = webrouter_legal.resources_from_hits(hits)
    assert len(res) == 1
    assert res[0].kind == "support_centre"
    assert res[0].phone == "519-741-8633"
    assert res[0].name == "Sexual Assault Support Centre"
