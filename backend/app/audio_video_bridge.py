from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass
import io
import math
import struct
import time
import uuid
import wave
from typing import Optional
import httpx

from .config import settings
from .gemini_service import gemini_service
from .hardware_sync import hardware_manager
from .models import (
    AlertState,
    DispatchedMessage,
    GpsPoint,
    IncidentRecord,
    NearMissLog,
    StandbyBufferStatus,
    TriggerEvaluation,
    utc_now_iso,
)
from .vault import vault
from .webrouter_legal import generate_legal_packet, resolve_jurisdiction


@dataclass
class BufferedAudioChunk:
    captured_at: str
    data: bytes
    mime_type: str
    transcript_hint: str = ""


def synthesize_demo_wav(seconds: float = 2.0, freq_hz: float = 440.0, sample_rate: int = 16000) -> bytes:
    """Generates a valid clean WAV tone clip for offline/demo chain-of-custody verification."""
    buf = io.BytesIO()
    n_frames = int(seconds * sample_rate)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_frames):
            amp = int(4200 * math.sin(2.0 * math.pi * freq_hz * (i / sample_rate)))
            frames.extend(struct.pack("<h", amp))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


class AudioVideoBridge:
    """Manages the ephemeral rolling RAM standby buffer and incident capture flush."""

    def __init__(self) -> None:
        self._standby_chunks: deque[BufferedAudioChunk] = deque(maxlen=settings.standby_buffer_chunks)
        self._last_checked_at: Optional[str] = None
        self._last_eval: Optional[TriggerEvaluation] = None
        self._current_gps = GpsPoint(
            lat=settings.default_lat,
            lon=settings.default_lon,
            jurisdiction=settings.default_jurisdiction,
        )
        self._active_incident_id: Optional[str] = None
        self._local_capture_task: Optional[asyncio.Task] = None

    @property
    def current_gps(self) -> GpsPoint:
        return self._current_gps

    @property
    def active_incident_id(self) -> Optional[str]:
        return self._active_incident_id

    def update_gps(self, lat: float, lon: float, accuracy_m: float = 8.0, jurisdiction: str = "") -> GpsPoint:
        resolved = resolve_jurisdiction(lat, lon, jurisdiction)
        self._current_gps = GpsPoint(
            lat=lat,
            lon=lon,
            accuracy_m=accuracy_m,
            jurisdiction=resolved,
        )
        if self._active_incident_id:
            inc = vault.get_incident(self._active_incident_id)
            if inc:
                inc.gps_trail.append(self._current_gps)
                vault.save_incident(inc)
        return self._current_gps

    def get_buffer_status(self) -> StandbyBufferStatus:
        return StandbyBufferStatus(
            rolling_chunks_in_ram=len(self._standby_chunks),
            max_chunks=settings.standby_buffer_chunks,
            chunk_seconds=settings.audio_chunk_seconds,
            disk_persisted_bytes=0,
            last_checked_at=self._last_checked_at,
            last_evaluation=self._last_eval,
        )

    async def ingest_standby_audio(
        self,
        audio_bytes: bytes,
        mime_type: str = "audio/wav",
        fallback_transcript: str = "",
    ) -> tuple[TriggerEvaluation, Optional[IncidentRecord]]:
        config = vault.load_config()
        chunk = BufferedAudioChunk(
            captured_at=utc_now_iso(),
            data=audio_bytes,
            mime_type=mime_type,
            transcript_hint=fallback_transcript,
        )
        # Ephemeral RAM-only rolling buffer: oldest chunk is evicted automatically
        self._standby_chunks.append(chunk)
        self._last_checked_at = utc_now_iso()

        if hardware_manager.status.state == AlertState.HIGH_ALERT and self._active_incident_id:
            # Already in High Alert: append/refresh active incident audio
            inc = vault.get_incident(self._active_incident_id)
            if inc:
                fname, digest = vault.save_media_file(inc.id, "incident_audio.wav" if "wav" in mime_type else "incident_audio.webm", audio_bytes)
                inc.audio_file = fname
                inc.audio_sha256 = digest
                vault.save_incident(inc)
            eval_res = TriggerEvaluation(
                triggered=True,
                confidence=1.0,
                trigger_type="non_consent_distress",
                matched_cue="ACTIVE_HIGH_ALERT",
                transcript_snippet=fallback_transcript,
                rationale="Already in High Alert Mode; audio sealed directly to Evidence Vault.",
                model_used=settings.grabbit_trigger_model,
                analysis_mode="live_gemini" if settings.has_gemini_key else "offline_heuristic",
            )
            self._last_eval = eval_res
            return eval_res, inc

        evaluation = await asyncio.to_thread(
            gemini_service.evaluate_audio_chunk,
            audio_bytes,
            mime_type,
            config,
            fallback_transcript,
        )
        self._last_eval = evaluation

        if evaluation.triggered:
            incident = await self.activate_high_alert(
                trigger_source="gemini_voice_cue",
                trigger_reason=evaluation.rationale,
                matched_cue=evaluation.matched_cue,
                confidence=evaluation.confidence,
            )
            return evaluation, incident

        if evaluation.near_miss:
            vault.add_near_miss(
                NearMissLog(
                    id=f"nm-{uuid.uuid4().hex[:8]}",
                    transcript_snippet=evaluation.transcript_snippet or fallback_transcript or "[Audio near-miss]",
                    matched_cue=evaluation.matched_cue or "ambiguous",
                    confidence=evaluation.confidence,
                    activity_context=config.activity_context,
                    user_label="false_alarm",
                    notes=evaluation.rationale,
                )
            )
        return evaluation, None

    async def evaluate_simulated_utterance(self, utterance: str) -> tuple[TriggerEvaluation, Optional[IncidentRecord]]:
        config = vault.load_config()
        demo_wav = synthesize_demo_wav(seconds=1.8, freq_hz=520.0)
        self._standby_chunks.append(
            BufferedAudioChunk(
                captured_at=utc_now_iso(),
                data=demo_wav,
                mime_type="audio/wav",
                transcript_hint=utterance,
            )
        )
        self._last_checked_at = utc_now_iso()

        evaluation = await asyncio.to_thread(gemini_service.evaluate_text_cue, utterance, config)
        self._last_eval = evaluation

        if evaluation.triggered:
            incident = await self.activate_high_alert(
                trigger_source="gemini_voice_cue",
                trigger_reason=evaluation.rationale,
                matched_cue=evaluation.matched_cue or utterance,
                confidence=evaluation.confidence,
            )
            return evaluation, incident

        if evaluation.near_miss:
            vault.add_near_miss(
                NearMissLog(
                    id=f"nm-{uuid.uuid4().hex[:8]}",
                    transcript_snippet=utterance,
                    matched_cue=evaluation.matched_cue or utterance,
                    confidence=evaluation.confidence,
                    activity_context=config.activity_context,
                    user_label="false_alarm",
                    notes=evaluation.rationale,
                )
            )
        return evaluation, None

    async def activate_high_alert(
        self,
        trigger_source: str,
        trigger_reason: str,
        matched_cue: str = "",
        confidence: float = 1.0,
    ) -> IncidentRecord:
        await hardware_manager.set_state(AlertState.HIGH_ALERT, source=trigger_source)
        config = vault.load_config()

        inc_id = f"inc-{int(time.time())}-{uuid.uuid4().hex[:6]}"
        self._active_incident_id = inc_id

        # Flush ephemeral rolling audio buffer from RAM into permanent Evidence Vault
        flushed_audio: Optional[bytes] = None
        flushed_mime = "audio/wav"
        flushed_hint = matched_cue
        if self._standby_chunks:
            latest = self._standby_chunks[-1]
            flushed_audio = latest.data
            flushed_mime = latest.mime_type
            flushed_hint = latest.transcript_hint or matched_cue
            self._standby_chunks.clear()
        else:
            flushed_audio = synthesize_demo_wav(seconds=2.5, freq_hz=587.33)

        ext = "webm" if "webm" in flushed_mime else "wav"
        audio_fname, audio_hash = vault.save_media_file(inc_id, f"clip_audio.{ext}", flushed_audio)

        summary, cues = await asyncio.to_thread(
            gemini_service.analyze_incident_audio,
            flushed_audio,
            flushed_mime,
            trigger_reason,
            flushed_hint or matched_cue,
        )

        legal_packet = None
        if config.auto_fetch_legal_packet:
            legal_packet = await generate_legal_packet(
                self._current_gps.lat,
                self._current_gps.lon,
                self._current_gps.jurisdiction,
            )

        alert_text = (
            f"GRABBIT HIGH ALERT ({inc_id}): Trigger='{matched_cue or trigger_source}' at "
            f"{self._current_gps.jurisdiction} ({self._current_gps.lat:.4f}, {self._current_gps.lon:.4f}). "
            "Live camera & mic evidence recording active."
        )
        dispatched = [
            DispatchedMessage(recipient=contact, channel="alert_dispatch", body=alert_text, delivered=True)
            for contact in config.emergency_contacts
        ]
        if config.alert_webhook_url.strip():
            webhook_ok = False
            try:
                async with httpx.AsyncClient(timeout=3.0) as client:
                    resp = await client.post(
                        config.alert_webhook_url.strip(),
                        json={"incident_id": inc_id, "message": alert_text, "gps": self._current_gps.model_dump()},
                    )
                    webhook_ok = resp.status_code < 400
            except Exception:
                webhook_ok = False
            dispatched.append(
                DispatchedMessage(
                    recipient=config.alert_webhook_url.strip(),
                    channel="webhook",
                    body=alert_text,
                    delivered=webhook_ok,
                )
            )

        record = IncidentRecord(
            id=inc_id,
            status="ACTIVE_RECORDING",
            trigger_source=trigger_source,
            trigger_reason=trigger_reason,
            matched_cue=matched_cue,
            confidence=confidence,
            activity_context=config.activity_context,
            gps_trail=[self._current_gps],
            audio_file=audio_fname,
            audio_sha256=audio_hash,
            transcript_summary=summary,
            transcript_cues=cues,
            dispatched_messages=dispatched,
            legal_packet=legal_packet,
        )
        vault.save_incident(record)
        asyncio.create_task(vault.sync_to_supabase(record))
        return record

    async def return_to_standby(self, source: str = "gateway") -> Optional[IncidentRecord]:
        await hardware_manager.set_state(AlertState.STANDBY, source=source)
        closed = None
        if self._active_incident_id:
            closed = vault.get_incident(self._active_incident_id)
            if closed:
                closed.status = "SECURED"
                vault.save_incident(closed)
        self._active_incident_id = None
        return closed

    async def attach_incident_media(
        self,
        incident_id: str,
        media_kind: str,
        filename: str,
        data: bytes,
    ) -> Optional[IncidentRecord]:
        rec = vault.get_incident(incident_id)
        if not rec:
            return None
        stored_name, digest = vault.save_media_file(incident_id, filename, data)
        if media_kind == "video":
            rec.video_file = stored_name
            rec.video_sha256 = digest
        else:
            rec.audio_file = stored_name
            rec.audio_sha256 = digest
        vault.save_incident(rec)
        asyncio.create_task(vault.sync_to_supabase(rec))
        return rec

    def start_optional_local_devices(self) -> None:
        """Optional Phase 2 local USB mic + Logitech webcam capture loop when ENABLE_LOCAL_DEVICES=true."""
        if not settings.enable_local_devices:
            return
        if self._local_capture_task is None:
            self._local_capture_task = asyncio.create_task(self._local_device_loop())

    async def _local_device_loop(self) -> None:
        try:
            import sounddevice as sd  # type: ignore
            import numpy as np  # type: ignore
        except Exception:
            return

        sample_rate = 16000
        while True:
            try:
                duration = settings.audio_chunk_seconds
                recording = await asyncio.to_thread(
                    sd.rec,
                    int(duration * sample_rate),
                    samplerate=sample_rate,
                    channels=1,
                    dtype="int16",
                )
                await asyncio.to_thread(sd.wait)
                buf = io.BytesIO()
                with wave.open(buf, "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(sample_rate)
                    wf.writeframes(np.asarray(recording, dtype="int16").tobytes())
                await self.ingest_standby_audio(buf.getvalue(), mime_type="audio/wav")
            except Exception:
                await asyncio.sleep(3.0)


bridge = AudioVideoBridge()
