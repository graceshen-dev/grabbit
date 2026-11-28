from __future__ import annotations

import base64
import json
import re
from typing import Optional
from google import genai
from pydantic import BaseModel, Field

from .config import settings
from .models import (
    CalibrationReport,
    LegalPacket,
    LegalResourceLink,
    NearMissLog,
    TranscriptCue,
    TriggerConfig,
    TriggerEvaluation,
)


DISTRESS_PATTERNS = [
    r"\bstop\b.*\bno\b",
    r"\bi said no\b",
    r"\blet go of me\b",
    r"\bget off me\b",
    r"\bdon'?t touch me\b",
    r"\bleave me alone\b",
    r"\bplease stop\b",
    r"\bhelp me\b",
    r"\bi do not consent\b",
    r"\bnot okay\b",
]

NEAR_MISS_PATTERNS = [
    r"\bstop\b",
    r"\bno way\b",
    r"\bwait\b",
    r"\bhelp\b",
    r"\boh no\b",
]


class _TranscriptOutput(BaseModel):
    summary: str = Field(description="Concise neutral summary of the incident audio.")
    cues: list[TranscriptCue] = Field(default_factory=list)


class _LegalSynthesisOutput(BaseModel):
    recording_consent_rule: str
    evidence_admissibility_summary: str
    sane_hospital_locations: list[str]
    crisis_hotlines: list[str]
    actionable_next_steps: list[str]
    chain_of_custody_notes: str


class GeminiSafetyService:
    """Handles Trigger Detection, Activity Calibration, Transcript Analysis, and Legal Synthesis."""

    def __init__(self) -> None:
        self._client: Optional[genai.Client] = None

    def _get_client(self) -> Optional[genai.Client]:
        if not settings.has_gemini_key:
            return None
        if self._client is None:
            self._client = genai.Client(api_key=settings.gemini_api_key.strip())
        return self._client

    def _heuristic_eval(self, text: str, config: TriggerConfig) -> TriggerEvaluation:
        normalized = text.lower().strip()

        for excl in config.excluded_phrases:
            if excl.lower().strip() and excl.lower().strip() in normalized:
                return TriggerEvaluation(
                    triggered=False,
                    confidence=0.18,
                    trigger_type="near_miss",
                    matched_cue=excl,
                    transcript_snippet=text,
                    near_miss=True,
                    rationale=f"Matched calibration exclusion '{excl}' for {config.activity_context}.",
                    model_used="offline-heuristic",
                    analysis_mode="offline_heuristic",
                )

        for phrase in config.custom_phrases:
            p = phrase.lower().strip()
            if p and p in normalized:
                return TriggerEvaluation(
                    triggered=True,
                    confidence=0.96,
                    trigger_type="custom_safeword",
                    matched_cue=phrase,
                    transcript_snippet=text,
                    near_miss=False,
                    rationale=f"Detected custom safe-word/phrase '{phrase}'.",
                    model_used="offline-heuristic",
                    analysis_mode="offline_heuristic",
                )

        for pat in DISTRESS_PATTERNS:
            m = re.search(pat, normalized)
            if m:
                conf = 0.89 if config.activity_context in {"evening_walk", "commute", "solo"} else 0.82
                triggered = conf >= config.sensitivity
                return TriggerEvaluation(
                    triggered=triggered,
                    confidence=conf,
                    trigger_type="non_consent_distress" if triggered else "near_miss",
                    matched_cue=m.group(0),
                    transcript_snippet=text,
                    near_miss=not triggered,
                    rationale=(
                        f"Semantic non-consent/distress cue '{m.group(0)}' exceeded sensitivity threshold ({config.sensitivity:.2f})."
                        if triggered
                        else f"Detected '{m.group(0)}' below sensitivity threshold ({config.sensitivity:.2f}); logged as near-miss."
                    ),
                    model_used="offline-heuristic",
                    analysis_mode="offline_heuristic",
                )

        for pat in NEAR_MISS_PATTERNS:
            m = re.search(pat, normalized)
            if m:
                return TriggerEvaluation(
                    triggered=False,
                    confidence=0.45,
                    trigger_type="near_miss",
                    matched_cue=m.group(0),
                    transcript_snippet=text,
                    near_miss=True,
                    rationale=f"Ambiguous word '{m.group(0)}' during '{config.activity_context}'; logged for calibration.",
                    model_used="offline-heuristic",
                    analysis_mode="offline_heuristic",
                )

        return TriggerEvaluation(
            triggered=False,
            confidence=0.05,
            trigger_type="none",
            matched_cue="",
            transcript_snippet=text,
            near_miss=False,
            rationale="Ambient speech within normal standby bounds.",
            model_used="offline-heuristic",
            analysis_mode="offline_heuristic",
        )

    def evaluate_audio_chunk(
        self,
        audio_bytes: bytes,
        mime_type: str,
        config: TriggerConfig,
        fallback_transcript: str = "",
    ) -> TriggerEvaluation:
        client = self._get_client()
        if client is None:
            return self._heuristic_eval(
                fallback_transcript or "[Audio chunk captured in standby; set GEMINI_API_KEY for live audio inference]",
                config,
            )

        prompt = (
            "You are Grabbit's real-time safety trigger detector evaluating a rolling 5-10 second audio snippet "
            f"during user activity context '{config.activity_context}'.\n"
            f"Custom safe-words/phrases (ALWAYS trigger if clearly spoken): {config.custom_phrases}\n"
            f"Calibrated false-positive exclusions (do NOT trigger on these benign phrases): {config.excluded_phrases}\n"
            f"Trigger sensitivity threshold: {config.sensitivity:.2f}\n\n"
            "Analyze the audio for:\n"
            "1. Custom safe-word/phrase.\n"
            "2. Genuine semantic distress or verbal non-consent cues (e.g., 'Stop, I said no', 'Let go of me', 'Get off me', pleading/fearful tone).\n"
            "3. Benign near-misses (e.g., joking/cheering at a concert/party/movie using words like 'stop' or 'no way').\n"
            "Return strict JSON matching the schema. Keep transcript_snippet concise and verbatim."
        )

        try:
            interaction = client.interactions.create(
                model=settings.grabbit_trigger_model,
                input=[
                    {"type": "text", "text": prompt},
                    {
                        "type": "audio",
                        "data": base64.b64encode(audio_bytes).decode("utf-8"),
                        "mime_type": mime_type,
                    },
                ],
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": TriggerEvaluation.model_json_schema(),
                },
            )
            parsed = TriggerEvaluation.model_validate_json(interaction.output_text)
            parsed.model_used = settings.grabbit_trigger_model
            parsed.analysis_mode = "live_gemini"
            if parsed.confidence < config.sensitivity and parsed.trigger_type == "non_consent_distress":
                parsed.triggered = False
                parsed.near_miss = True
                parsed.trigger_type = "near_miss"
            return parsed
        except Exception as exc:
            res = self._heuristic_eval(fallback_transcript or f"[Audio fallback after Gemini error: {exc}]", config)
            res.rationale = f"{res.rationale} (Gemini fallback: {exc})"
            return res

    def evaluate_text_cue(self, utterance: str, config: TriggerConfig) -> TriggerEvaluation:
        client = self._get_client()
        if client is None:
            return self._heuristic_eval(utterance, config)

        prompt = (
            "You are Grabbit's real-time contextual trigger detector evaluating an incoming voice utterance "
            f"during user activity context '{config.activity_context}'.\n"
            f"Custom safe-words/phrases (ALWAYS trigger if present): {config.custom_phrases}\n"
            f"Calibrated exclusions (benign phrases to ignore): {config.excluded_phrases}\n"
            f"Sensitivity threshold: {config.sensitivity:.2f}\n"
            f"Utterance: \"{utterance}\"\n\n"
            "Classify whether this should trigger HIGH_ALERT, log as a near_miss, or stay STANDBY."
        )
        try:
            interaction = client.interactions.create(
                model=settings.grabbit_trigger_model,
                input=prompt,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": TriggerEvaluation.model_json_schema(),
                },
            )
            parsed = TriggerEvaluation.model_validate_json(interaction.output_text)
            parsed.model_used = settings.grabbit_trigger_model
            parsed.analysis_mode = "live_gemini"
            return parsed
        except Exception:
            return self._heuristic_eval(utterance, config)

    def run_activity_calibration(
        self,
        near_misses: list[NearMissLog],
        config: TriggerConfig,
    ) -> CalibrationReport:
        if not near_misses:
            return CalibrationReport(
                model_used="offline-heuristic",
                analysis_mode="offline_heuristic",
                summary="No near-miss phrases logged yet. Current sensitivity and exclusions are balanced.",
                recommended_sensitivity=config.sensitivity,
                suggested_exclusions=[],
                activity_insights=[
                    f"Active context '{config.activity_context}' currently has 0 false-alarm logs."
                ],
                false_positive_rate_estimate=0.0,
            )

        client = self._get_client()
        if client is not None:
            logs_payload = [m.model_dump() for m in near_misses[-25:]]
            prompt = (
                "You are Grabbit's Activity Calibration & False-Positive Tuning engine.\n"
                f"Current config: sensitivity={config.sensitivity}, context='{config.activity_context}', "
                f"custom_phrases={config.custom_phrases}, excluded_phrases={config.excluded_phrases}.\n"
                f"Recent near-miss logs:\n{json.dumps(logs_payload, indent=2)}\n\n"
                "Analyze false-alarm patterns by activity context (concerts, parties, movies, workouts) and recommend "
                "a calibrated sensitivity (0.20-0.98) plus specific benign phrases to add to excluded_phrases without "
                "weakening genuine non-consent detection."
            )
            try:
                interaction = client.interactions.create(
                    model=settings.grabbit_analysis_model,
                    input=prompt,
                    response_format={
                        "type": "text",
                        "mime_type": "application/json",
                        "schema": CalibrationReport.model_json_schema(),
                    },
                )
                report = CalibrationReport.model_validate_json(interaction.output_text)
                report.model_used = settings.grabbit_analysis_model
                report.analysis_mode = "live_gemini"
                return report
            except Exception:
                pass

        false_alarms = [m for m in near_misses if m.user_label == "false_alarm"]
        fp_rate = round(len(false_alarms) / max(len(near_misses), 1), 2)
        noisy_contexts = {"concert", "party", "workout", "movie"}
        rec_sens = config.sensitivity
        if fp_rate >= 0.5 and config.activity_context in noisy_contexts:
            rec_sens = min(0.9, round(config.sensitivity + 0.06, 2))

        suggested = []
        for m in false_alarms:
            cue = m.matched_cue.strip()
            if cue and cue.lower() not in [e.lower() for e in config.excluded_phrases] and cue not in suggested:
                if len(cue.split()) >= 2 or m.activity_context in noisy_contexts:
                    suggested.append(m.transcript_snippet[:48].strip())

        contexts_seen = sorted({m.activity_context for m in near_misses})
        return CalibrationReport(
            model_used="offline-heuristic",
            analysis_mode="offline_heuristic",
            summary=(
                f"Reviewed {len(near_misses)} near-miss event(s) across {', '.join(contexts_seen)}. "
                f"Estimated false-alarm ratio is {int(fp_rate * 100)}%."
            ),
            recommended_sensitivity=rec_sens,
            suggested_exclusions=suggested[:4],
            activity_insights=[
                f"In '{ctx}' sessions, ambient speech occasionally overlaps with short stop/wait interjections."
                for ctx in contexts_seen
            ],
            false_positive_rate_estimate=fp_rate,
        )

    def analyze_incident_audio(
        self,
        audio_bytes: Optional[bytes],
        mime_type: str,
        trigger_reason: str,
        matched_cue: str,
    ) -> tuple[str, list[TranscriptCue]]:
        client = self._get_client()
        if client is not None and audio_bytes:
            prompt = (
                "Transcribe this safety incident audio clip concisely and flag any verbal non-consent cues, "
                "boundary statements, or distress markers (e.g., 'Stop', 'No', 'Let go', safe-word). "
                "Return strict JSON with summary and timestamped cues."
            )
            try:
                interaction = client.interactions.create(
                    model=settings.grabbit_analysis_model,
                    input=[
                        {"type": "text", "text": prompt},
                        {
                            "type": "audio",
                            "data": base64.b64encode(audio_bytes).decode("utf-8"),
                            "mime_type": mime_type,
                        },
                    ],
                    response_format={
                        "type": "text",
                        "mime_type": "application/json",
                        "schema": _TranscriptOutput.model_json_schema(),
                    },
                )
                parsed = _TranscriptOutput.model_validate_json(interaction.output_text)
                return parsed.summary, parsed.cues
            except Exception:
                pass

        summary = f"Incident captured via {trigger_reason}."
        cues = []
        if matched_cue:
            cues.append(
                TranscriptCue(
                    timestamp_offset="00:02",
                    speaker="Wearer",
                    text=matched_cue,
                    is_non_consent_cue=True,
                    cue_category="trigger_cue",
                )
            )
        return summary, cues

    def synthesize_legal_packet(
        self,
        jurisdiction: str,
        lat: float,
        lon: float,
        provider_used: str,
        extracted_docs: list[dict[str, str]],
        fallback_packet: LegalPacket,
    ) -> LegalPacket:
        client = self._get_client()
        if client is None or not extracted_docs:
            return fallback_packet

        doc_bundle = "\n\n---\n\n".join(
            f"TITLE: {d.get('title', '')}\nURL: {d.get('url', '')}\nCONTENT:\n{d.get('content', '')[:3500]}"
            for d in extracted_docs[:5]
        )

        prompt = (
            f"You are Grabbit's Post-Incident Legal & Evidence Preservation Assistant.\n"
            f"Location: {jurisdiction} (lat={lat:.4f}, lon={lon:.4f}).\n"
            "Synthesize the extracted web pages below into a calm, clear, legally grounded Actionable Next-Steps & "
            "Chain-of-Custody Packet for a survivor. Do NOT invent phone numbers or hospital names that are not "
            "supported by the extracted text or established public emergency numbers (e.g., 911). Be concise and practical.\n\n"
            f"EXTRACTED WEB DOCUMENTS:\n{doc_bundle}"
        )

        try:
            interaction = client.interactions.create(
                model=settings.grabbit_analysis_model,
                input=prompt,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": _LegalSynthesisOutput.model_json_schema(),
                },
            )
            synthesized = _LegalSynthesisOutput.model_validate_json(interaction.output_text)
            return LegalPacket(
                jurisdiction=jurisdiction,
                coordinates={"lat": lat, "lon": lon},
                webrouter_provider=provider_used,
                recording_consent_rule=synthesized.recording_consent_rule,
                evidence_admissibility_summary=synthesized.evidence_admissibility_summary,
                sane_hospital_locations=synthesized.sane_hospital_locations,
                crisis_hotlines=synthesized.crisis_hotlines,
                actionable_next_steps=synthesized.actionable_next_steps,
                chain_of_custody_notes=synthesized.chain_of_custody_notes,
                extracted_sources=[
                    LegalResourceLink(
                        title=d.get("title") or d.get("url", "Source"),
                        url=d.get("url", ""),
                        snippet=d.get("content", "")[:220],
                        category=d.get("category", "evidence_guide"),
                    )
                    for d in extracted_docs
                ],
                synthesis_mode="live_gemini",
            )
        except Exception:
            return fallback_packet


gemini_service = GeminiSafetyService()
