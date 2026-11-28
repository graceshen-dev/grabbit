from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class AlertState(str, Enum):
    STANDBY = "STANDBY"
    HIGH_ALERT = "HIGH_ALERT"


class GpsPoint(BaseModel):
    lat: float
    lon: float
    accuracy_m: float = 8.0
    jurisdiction: str = "Waterloo, Ontario, Canada"
    timestamp: str = Field(default_factory=utc_now_iso)


class HardwareStatus(BaseModel):
    state: AlertState = AlertState.STANDBY
    stealth_mode: bool = False
    led_color: Literal["GREEN", "RED", "OFF"] = "GREEN"
    haptic_active: bool = False
    vibrating: bool = False
    haptic_pulse_count: int = 0
    esp32_connected: bool = False
    esp32_mode: Literal["PHYSICAL", "DIGITAL_TWIN"] = "DIGITAL_TWIN"
    esp32_base_url: str = ""
    mic_connected: bool = True
    mic_on: bool = True
    mic_source: str = "Influencer USB-C Mic"
    webcam_connected: bool = True
    camera_on: bool = False
    webcam_source: str = "Logitech USB Camera"
    last_transition_source: str = "boot"
    # Bluetooth link to the SafetyClip (hardware/main firmware)
    ble_state: Literal["off", "starting", "scanning", "connecting", "connected", "error"] = "off"
    ble_device: str = ""
    ble_error: str = ""
    ble_last_packet: str = ""
    last_updated: str = Field(default_factory=utc_now_iso)


class TriggerConfig(BaseModel):
    custom_phrases: list[str] = Field(
        default_factory=lambda: [
            "carrot pen",
            "bunny hop",
            "check my scarf",
        ]
    )
    excluded_phrases: list[str] = Field(
        default_factory=lambda: [
            "stop the song",
            "no way that happened",
        ]
    )
    emergency_contacts: list[str] = Field(
        default_factory=lambda: [
            "Trusted Contact (+1-519-555-0142)",
            "Campus Safety Dispatch",
        ]
    )
    alert_webhook_url: str = ""
    sensitivity: float = Field(default=0.72, ge=0.2, le=0.98)
    activity_context: str = "evening_walk"
    auto_fetch_legal_packet: bool = True
    # Survivor's explicit opt-in before any recording is sent to Gemini for transcription/analysis.
    gemini_review_consent: bool = False
    # Display rotation for a camera mounted sideways (0/90/180/270). Recordings are never re-encoded.
    camera_rotation: int = Field(default=0, ge=0, le=270)


class TriggerEvaluation(BaseModel):
    triggered: bool = Field(description="True only when a custom safe-word or genuine non-consent/distress cue is detected.")
    confidence: float = Field(ge=0.0, le=1.0, description="Confidence score between 0 and 1.")
    trigger_type: Literal["none", "custom_safeword", "non_consent_distress", "near_miss"] = "none"
    matched_cue: str = Field(default="", description="Exact phrase or cue detected.")
    transcript_snippet: str = Field(default="", description="Verbatim speech snippet heard in the audio.")
    near_miss: bool = Field(default=False, description="True if distress-like words appeared in a benign/ambiguous context.")
    rationale: str = Field(default="", description="Brief explanation of why this triggered, was a near-miss, or stayed standby.")
    model_used: str = ""
    analysis_mode: Literal["live_gemini", "offline_heuristic"] = "offline_heuristic"


class NearMissLog(BaseModel):
    id: str
    timestamp: str = Field(default_factory=utc_now_iso)
    transcript_snippet: str
    matched_cue: str
    confidence: float
    activity_context: str
    user_label: Literal["false_alarm", "valid_test", "unreviewed"] = "unreviewed"
    notes: str = ""


class CalibrationReport(BaseModel):
    generated_at: str = Field(default_factory=utc_now_iso)
    model_used: str
    analysis_mode: Literal["live_gemini", "offline_heuristic"]
    summary: str
    recommended_sensitivity: float = Field(ge=0.2, le=0.98)
    suggested_exclusions: list[str] = Field(default_factory=list)
    activity_insights: list[str] = Field(default_factory=list)
    false_positive_rate_estimate: float = Field(ge=0.0, le=1.0)


class TranscriptCue(BaseModel):
    timestamp_offset: str
    speaker: str = "Voice"
    text: str
    is_non_consent_cue: bool = False
    cue_category: str = ""


class DispatchedMessage(BaseModel):
    recipient: str
    channel: str = "alert_dispatch"
    body: str
    sent_at: str = Field(default_factory=utc_now_iso)
    delivered: bool = True


class LegalResourceLink(BaseModel):
    title: str
    url: str
    snippet: str = ""
    category: Literal[
        "recording_law",
        "sane_hospital",
        "crisis_hotline",
        "evidence_guide",
        "evidence_preservation",
        "local_support",
        "reporting",
    ] = "evidence_guide"


class LocalResource(BaseModel):
    """A real, nearby place or line found via WebRouter (never invented)."""

    name: str
    kind: Literal["crisis_line", "treatment_centre", "support_centre", "police", "legal_aid", "other"] = "other"
    phone: str = ""
    address: str = ""
    url: str = ""
    note: str = ""


class LegalPacket(BaseModel):
    generated_at: str = Field(default_factory=utc_now_iso)
    jurisdiction: str
    coordinates: dict[str, float]
    webrouter_provider: str = "cached_legal_guide"
    recording_consent_rule: str
    evidence_admissibility_summary: str
    sane_hospital_locations: list[str] = Field(default_factory=list)
    crisis_hotlines: list[str] = Field(default_factory=list)
    actionable_next_steps: list[str] = Field(default_factory=list)
    chain_of_custody_notes: str = ""
    extracted_sources: list[LegalResourceLink] = Field(default_factory=list)
    synthesis_mode: Literal["live_gemini", "offline_heuristic"] = "offline_heuristic"
    # Jurisdiction-specific evidence preservation rules + nearby resources (WebRouter)
    evidence_preservation_rules: list[str] = Field(default_factory=list)
    local_resources: list[LocalResource] = Field(default_factory=list)
    webrouter_queries: list[str] = Field(default_factory=list)


class IncidentRecord(BaseModel):
    id: str
    created_at: str = Field(default_factory=utc_now_iso)
    status: Literal["ACTIVE_RECORDING", "SECURED"] = "ACTIVE_RECORDING"
    trigger_source: str
    trigger_reason: str
    matched_cue: str = ""
    confidence: float = 1.0
    activity_context: str = "evening_walk"
    gps_trail: list[GpsPoint] = Field(default_factory=list)
    audio_file: Optional[str] = None
    video_file: Optional[str] = None
    audio_sha256: Optional[str] = None
    video_sha256: Optional[str] = None
    manifest_sha256: Optional[str] = None
    transcript_summary: str = ""
    transcript_cues: list[TranscriptCue] = Field(default_factory=list)
    dispatched_messages: list[DispatchedMessage] = Field(default_factory=list)
    legal_packet: Optional[LegalPacket] = None
    supabase_synced: bool = False
    extra: dict[str, Any] = Field(default_factory=dict)


class HashVerificationResult(BaseModel):
    incident_id: str
    verified: bool
    audio_match: Optional[bool] = None
    video_match: Optional[bool] = None
    manifest_match: bool
    expected_manifest_sha256: Optional[str] = None
    computed_manifest_sha256: str
    checked_at: str = Field(default_factory=utc_now_iso)


class StandbyBufferStatus(BaseModel):
    rolling_chunks_in_ram: int
    max_chunks: int
    chunk_seconds: int
    disk_persisted_bytes: int = 0
    last_checked_at: Optional[str] = None
    last_evaluation: Optional[TriggerEvaluation] = None
