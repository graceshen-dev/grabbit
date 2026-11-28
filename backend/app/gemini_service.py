from __future__ import annotations

import logging
import threading

import base64
import json
import re
from typing import Optional
from google import genai
from google.genai import types as genai_types
from pydantic import BaseModel, Field

from .config import settings
from .models import (
    CalibrationReport,
    LegalPacket,
    LegalResourceLink,
    NearMissLog,
    LocalResource,
    TranscriptCue,
    TriggerConfig,
    TriggerEvaluation,
)


log = logging.getLogger("grabbit.gemini")
GEMINI_CALL_TIMEOUT_S = 20   # analysis / legal synthesis
TRIGGER_CALL_TIMEOUT_S = 8   # live trigger checks must stay snappy


def call_with_deadline(fn, timeout: float, *args, **kwargs):
    """Run fn in a daemon thread and stop waiting after `timeout` seconds.
    Daemon threads never block process exit/reload if the remote call hangs."""
    box: dict = {}
    done = threading.Event()

    def runner():
        try:
            box["value"] = fn(*args, **kwargs)
        except BaseException as exc:  # re-raised in the caller
            box["error"] = exc
        finally:
            done.set()

    threading.Thread(target=runner, daemon=True, name="gemini-call").start()
    if not done.wait(timeout):
        raise TimeoutError(f"no reply within {timeout:.0f}s")
    if "error" in box:
        raise box["error"]
    return box["value"]

# Unambiguous non-consent / distress phrases. These ALWAYS trigger High Alert,
# regardless of sensitivity or activity context.
STRONG_DISTRESS_PATTERNS = [
    r"\bhelp me\b",
    r"\bsomeone help\b",
    r"\bsomebody help\b",
    r"\bstop it\b",
    r"\bstop that\b",
    r"\bplease stop\b",
    r"\bstop touching me\b",
    r"\bi said no\b",
    r"\bno means no\b",
    r"\blet (?:me )?go\b",
    r"\bget off(?: of)? me\b",
    r"\bget away from me\b",
    r"\bget your hands off\b",
    r"\bdon'?t touch me\b",
    r"\bleave me alone\b",
    r"\bback off\b",
    r"\byou'?re hurting me\b",
    r"\bi don'?t want (?:to|this)\b",
    r"\bi do not consent\b",
    r"\bi don'?t consent\b",
    r"\bcall (?:the )?(?:police|911|cops)\b",
    r"\bi (?:don'?t|do not) feel safe\b",
    r"\b(?:keeps?|stop|quit) grabbing\b",
    r"\bgrabbing (?:me\b|my (?:arm|wrist|hand|hair|neck|leg|waist|shoulder|body|chest|butt))",
    r"\bwhere are you taking me\b",
    r"\bi'?m scared\b",
]

# Softer distress cues: trigger when they clear the sensitivity threshold.
DISTRESS_PATTERNS = [
    r"\bstop\b.*\bno\b",
    r"\bnot okay\b",
    r"\bget out\b",
    r"\bwhat are you doing\b",
]

# Softer cues, weighted by how strongly they suggest distress on their own.
SOFT_CUES: dict[str, float] = {
    "help": 0.62,
    "don't": 0.46,
    "stop": 0.5,
    "ow": 0.44,
    "ouch": 0.44,
    "no": 0.38,
    "oh no": 0.36,
    "please": 0.3,
    "wait": 0.26,
    "hey": 0.2,
    "no way": 0.18,
}
DISTRESS_WORDS = {"help", "stop", "no", "don't", "please"}
NOISY_CONTEXTS = {"concert", "party", "movie", "workout"}


def score_soft_cues(text: str, context: str) -> tuple[float, str]:
    """Graded 0-1 distress score for phrases that aren't unambiguous on their own.
    Repetition, exclamation and stacking several cues raise it; noisy settings lower it."""
    t = text.lower()
    hits: list[tuple[str, float, int]] = []
    for cue, weight in SOFT_CUES.items():
        n = len(re.findall(rf"\b{re.escape(cue)}\b", t))
        if n:
            hits.append((cue, weight, n))
    if not hits:
        return 0.0, ""
    hits.sort(key=lambda h: h[1], reverse=True)
    top_cue, top_w, top_n = hits[0]
    total = sum(n for _, _, n in hits)
    score = top_w
    score += 0.1 * min(top_n - 1, 3)          # "help help" > "help"
    score += 0.05 * min(total - top_n, 3)     # several different cues together
    score += 0.06 if "!" in text else 0.0
    score -= 0.08 if context in NOISY_CONTEXTS else 0.0
    words = re.findall(r"[a-z']+", t)
    if len(words) > 12:                        # buried in a long casual sentence
        score -= 0.06
    return round(max(0.05, min(score, 0.94)), 2), top_cue


class _TranscriptOutput(BaseModel):
    summary: str = Field(description="Concise neutral summary of the incident audio.")
    cues: list[TranscriptCue] = Field(default_factory=list)


class _LegalSynthesisOutput(BaseModel):
    recording_consent_rule: str
    evidence_admissibility_summary: str
    evidence_preservation_rules: list[str] = Field(
        default_factory=list,
        description="Jurisdiction-specific rules for preserving evidence (kit time limits, storage without a police report, what to avoid), each one short sentence, only from the sources.",
    )
    local_resources: list[LocalResource] = Field(
        default_factory=list,
        description="Real nearby crisis lines, treatment centres, support centres, police/victim services or legal aid named in the sources, with phone/address/url copied exactly.",
    )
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
            # Hard time limit: an overloaded model must never stall trigger detection.
            self._client = genai.Client(
                api_key=settings.gemini_api_key.strip(),
                http_options=genai_types.HttpOptions(timeout=25_000),
            )
        return self._client

    def _interact(self, client: genai.Client, model: str, timeout: float | None = None, **kwargs):
        """Call the requested model; if it's overloaded/unavailable/slow, fall back to the
        fast trigger model so analysis still completes."""
        candidates = [model] + ([settings.grabbit_trigger_model] if model != settings.grabbit_trigger_model else [])
        last: Exception | None = None
        for m in candidates:
            try:
                # The interactions endpoint can hang on overloaded models and ignores
                # the client's HTTP timeout, so enforce our own deadline.
                return call_with_deadline(client.interactions.create, timeout or GEMINI_CALL_TIMEOUT_S, model=m, **kwargs)
            except Exception as exc:  # 503 high demand, timeout, unknown model...
                last = exc
                log.warning("Gemini %s failed (%s); %s", m, str(exc)[:120], "falling back" if m != candidates[-1] else "giving up")
        raise last  # type: ignore[misc]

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

        repeated = re.search(r"\b(help|stop|no)\b(?:[\s,!.]+\1\b)+", normalized)
        if repeated:
            return TriggerEvaluation(
                triggered=True,
                confidence=0.93,
                trigger_type="non_consent_distress",
                matched_cue=repeated.group(0),
                transcript_snippet=text,
                near_miss=False,
                rationale=f'Heard "{repeated.group(1)}" repeated, a strong sign of distress.',
                model_used="offline-heuristic",
                analysis_mode="offline_heuristic",
            )

        for pat in STRONG_DISTRESS_PATTERNS:
            m = re.search(pat, normalized)
            if m:
                return TriggerEvaluation(
                    triggered=True,
                    confidence=0.95,
                    trigger_type="non_consent_distress",
                    matched_cue=m.group(0),
                    transcript_snippet=text,
                    near_miss=False,
                    rationale=f"Heard \"{m.group(0)}\", a clear distress or non-consent phrase.",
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

        soft_score, soft_cue = score_soft_cues(text, config.activity_context)
        if soft_cue:
            triggered = soft_score >= config.sensitivity
            return TriggerEvaluation(
                triggered=triggered,
                confidence=soft_score,
                trigger_type="non_consent_distress" if triggered else "near_miss",
                matched_cue=soft_cue,
                transcript_snippet=text,
                near_miss=not triggered,
                rationale=(
                    f'"{soft_cue}" scored {soft_score:.2f}, above your sensitivity ({config.sensitivity:.2f}).'
                    if triggered
                    else f'"{soft_cue}" scored {soft_score:.2f}, below your sensitivity ({config.sensitivity:.2f}). Saved for review.'
                ),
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
        if fallback_transcript.strip():
            quick = self._heuristic_eval(fallback_transcript, config)
            if quick.triggered:
                return quick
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
            interaction = self._interact(
                client,
                timeout=TRIGGER_CALL_TIMEOUT_S,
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
        # Instant rules first: a clear call for help must never wait on a network round-trip.
        quick = self._heuristic_eval(utterance, config)
        client = self._get_client()
        if client is None or quick.triggered:
            return quick
        # Plain everyday speech with no distress cue at all: no need to ask Gemini.
        if quick.trigger_type == "none" and quick.confidence < 0.1:
            return quick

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
            interaction = self._interact(
                client,
                timeout=TRIGGER_CALL_TIMEOUT_S,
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
            if not parsed.triggered:
                fallback = self._heuristic_eval(utterance, config)
                if fallback.triggered:
                    return fallback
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
                interaction = self._interact(
                    client,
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
        should_trigger = [m for m in near_misses if m.user_label == "valid_test"]
        if should_trigger:
            # User says these were real: lower the bar to just below the strongest one missed.
            rec_sens = max(0.35, round(min(config.sensitivity, max(m.confidence for m in should_trigger)) - 0.02, 2))
        elif fp_rate >= 0.5 and config.activity_context in noisy_contexts:
            rec_sens = min(0.9, round(config.sensitivity + 0.06, 2))

        suggested = []
        for m in false_alarms:
            cue = m.matched_cue.strip()
            snippet_words = set(re.findall(r"[a-z']+", m.transcript_snippet.lower()))
            if snippet_words & DISTRESS_WORDS:
                continue  # never suggest ignoring calls for help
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
                interaction = self._interact(
                    client,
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
            f"CATEGORY: {d.get('category', '')}\nTITLE: {d.get('title', '')}\nURL: {d.get('url', '')}\n"
            f"CONTENT:\n{(d.get('content') or d.get('description') or '')[:3000]}"
            for d in extracted_docs[:12]
        )

        prompt = (
            "You are Grabbit's post-incident legal & evidence-preservation assistant, writing for a survivor of sexual "
            "assault or harassment. Tone: calm, plain, kind. Short sentences.\n"
            f"Location: {jurisdiction} (lat={lat:.4f}, lon={lon:.4f}).\n\n"
            "From ONLY the web pages below (found with Nimble WebRouter), produce:\n"
            "- recording_consent_rule: the recording-consent law that applies here, one or two sentences.\n"
            "- evidence_admissibility_summary: how digital recordings are treated as evidence here.\n"
            "- evidence_preservation_rules: 4-6 jurisdiction-specific rules (forensic kit time window, whether evidence "
            "can be stored without reporting and for how long, what to avoid before an exam).\n"
            "- local_resources: nearby real services. Copy names, phone numbers, addresses and URLs EXACTLY as written in "
            "the pages. Prefer services in or near the location. Omit anything not in the pages.\n"
            "- sane_hospital_locations, crisis_hotlines, actionable_next_steps, chain_of_custody_notes.\n\n"
            "NEVER invent phone numbers, addresses, organisations or legal rules. If the pages don't say, leave it out "
            "(public emergency numbers like 911 are fine).\n\n"
            f"WEB PAGES:\n{doc_bundle}"
        )

        try:
            interaction = self._interact(
                client,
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
                evidence_preservation_rules=synthesized.evidence_preservation_rules,
                local_resources=synthesized.local_resources,
                extracted_sources=[
                    LegalResourceLink(
                        title=d.get("title") or d.get("url", "Source"),
                        url=d.get("url", ""),
                        snippet=(d.get("description") or d.get("content", ""))[:220],
                        category=d.get("category", "evidence_guide"),
                    )
                    for d in extracted_docs
                ],
                synthesis_mode="live_gemini",
            )
        except Exception:
            return fallback_packet


gemini_service = GeminiSafetyService()
