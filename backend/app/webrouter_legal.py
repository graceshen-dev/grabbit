from __future__ import annotations

import asyncio
import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any
from web_router import UnsupportedParameterError, WebRouter, WebRouterError

from .geocode import reverse_geocode

from .gemini_service import gemini_service
from .models import LegalPacket, LegalResourceLink, LocalResource


def resolve_jurisdiction(lat: float, lon: float, requested: str = "") -> str:
    if requested.strip():
        return requested.strip()
    if 43.3 <= lat <= 43.6 and -80.7 <= lon <= -80.3:
        return "Waterloo, Ontario, Canada"
    if 43.55 <= lat <= 43.9 and -79.7 <= lon <= -79.1:
        return "Toronto, Ontario, Canada"
    return f"Jurisdiction near ({lat:.4f}, {lon:.4f})"


def _build_baseline_packet(jurisdiction: str, lat: float, lon: float, provider: str = "baseline_cache") -> LegalPacket:
    is_ontario = "ontario" in jurisdiction.lower() or "waterloo" in jurisdiction.lower() or "canada" in jurisdiction.lower()
    if is_ontario:
        return LegalPacket(
            jurisdiction=jurisdiction,
            coordinates={"lat": lat, "lon": lon},
            webrouter_provider=provider,
            recording_consent_rule=(
                "Canada Criminal Code Section 184 operates under a one-party consent rule: you may legally record "
                "a private conversation to which you are an active participant without notifying the other person."
            ),
            evidence_admissibility_summary=(
                "Under the Canada Evidence Act and Ontario court rules, digital audio/video recordings are admissible "
                "when authenticated via unbroken metadata, original unmodified files, and cryptographic SHA-256 hashes "
                "establishing chain of custody."
            ),
            sane_hospital_locations=[
                "St. Mary's General Hospital — Sexual Assault & Domestic Violence Treatment Centre (Kitchener/Waterloo Region)",
                "Grand River Hospital — Emergency & Regional Care Intake (Kitchener, ON)",
            ],
            crisis_hotlines=[
                "Sexual Assault Support Centre of Waterloo Region (SASC) 24/7 Support Line: 519-741-8633",
                "Assaulted Women's Helpline (Ontario 24/7): 1-866-863-0511",
                "Emergency Services: 911",
            ],
            actionable_next_steps=[
                "Move to a safe, well-lit public or trusted location first; keep your device charged.",
                "Do NOT edit, trim, rename, or re-encode the original Grabbit audio/video files—preserve the SHA-256 vault record.",
                "If seeking medical care or a Sexual Assault Evidence Kit (SAEK), avoid showering, washing clothes, or brushing teeth before visiting the SANE centre.",
                "Screenshot or export the Grabbit Chain-of-Custody manifest and GPS trail immediately for your advocate or police liaison.",
            ],
            chain_of_custody_notes=(
                "Grabbit sealed original media with UTC timestamps, GPS coordinates, and SHA-256 digests at capture time. "
                "Share the exported verification bundle rather than re-saved social/messaging copies."
            ),
            extracted_sources=[
                LegalResourceLink(
                    title="Justice Laws Canada — Criminal Code s. 184 (Interception of Communications)",
                    url="https://laws-lois.justice.gc.ca/eng/acts/c-46/section-184.html",
                    snippet="One-party consent exception for participants in a private communication.",
                    category="recording_law",
                ),
                LegalResourceLink(
                    title="Ontario Network of Sexual Assault / Domestic Violence Treatment Centres",
                    url="https://www.sadvtreatmentcentres.ca/",
                    snippet="24/7 hospital-based SANE & forensic evidence care across Ontario.",
                    category="sane_hospital",
                ),
                LegalResourceLink(
                    title="Sexual Assault Support Centre of Waterloo Region",
                    url="https://www.sascwr.org/",
                    snippet="24-hour confidential support, hospital accompaniment, and advocacy.",
                    category="crisis_hotline",
                ),
            ],
            synthesis_mode="offline_heuristic",
        )

    return LegalPacket(
        jurisdiction=jurisdiction,
        coordinates={"lat": lat, "lon": lon},
        webrouter_provider=provider,
        recording_consent_rule=(
            f"Check local one-party vs. two-party recording consent statutes for {jurisdiction}. "
            "Many jurisdictions provide safety/emergency exceptions when recording evidence of imminent harm."
        ),
        evidence_admissibility_summary=(
            "Preserve unmodified original files, UTC timestamps, GPS telemetry, and SHA-256 hashes to maintain "
            "a verifiable digital chain of custody."
        ),
        sane_hospital_locations=[
            f"Nearest Emergency Department with Sexual Assault Nurse Examiner (SANE) intake near {jurisdiction}",
        ],
        crisis_hotlines=[
            "Local Emergency Services: 911",
            "RAINN National Sexual Assault Hotline (US): 1-800-656-4673",
        ],
        actionable_next_steps=[
            "Reach a safe place and contact a trusted friend or local crisis advocate.",
            "Keep original Grabbit recordings intact without trimming or re-encoding.",
            "Preserve physical evidence (avoid showering or laundering clothing before medical exam).",
            "Export the Grabbit SHA-256 manifest packet for legal counsel or law enforcement.",
        ],
        chain_of_custody_notes="Cryptographic SHA-256 hashes and UTC timestamps preserved automatically by Grabbit Vault.",
        extracted_sources=[],
        synthesis_mode="offline_heuristic",
    )


# ---------------------------------------------------------------------------
# Nimble WebRouter research: jurisdiction rules + nearby resources
# ---------------------------------------------------------------------------

log = logging.getLogger("grabbit.webrouter")

SEARCH_TIMEOUT_S = 8
EXTRACT_TIMEOUT_S = 12
_router: WebRouter | None = None
_router_lock = threading.Lock()


def _get_router() -> WebRouter:
    """One shared client per process (WebRouter is thread-safe per its docs)."""
    global _router
    with _router_lock:
        if _router is None:
            _router = WebRouter()  # "auto": keyed providers first, then keyless ones
            try:
                _router.warmup()
            except Exception:
                pass
        return _router


def _research_queries(ctx: dict[str, str]) -> list[tuple[str, str]]:
    city, region, country = ctx["city"], ctx["region"], ctx["country"]
    area = ", ".join(p for p in [city, region] if p) or ctx["jurisdiction"]
    law_area = ", ".join(p for p in [region, country] if p) or ctx["jurisdiction"]
    return [
        (f"{law_area} law recording a conversation without consent one-party two-party", "recording_law"),
        (f"{law_area} sexual assault evidence kit how long after collection storage without police report", "evidence_preservation"),
        (f"sexual assault support centre {area} 24 hour crisis line", "local_support"),
        (f"sexual assault domestic violence treatment centre hospital {area}", "sane_hospital"),
        (f"{area} report sexual assault options police victim services legal advice", "reporting"),
    ]


def _search_one(router: WebRouter, query: str, category: str, country_code: str) -> tuple[str, list[dict[str, str]]]:
    kwargs: dict[str, Any] = {"max_results": 4, "timeout": SEARCH_TIMEOUT_S}
    if country_code:
        kwargs["country"] = country_code
    try:
        res = router.search(query, **kwargs)
    except UnsupportedParameterError:
        kwargs.pop("country", None)  # some backends don't accept this country code
        res = router.search(query, **kwargs)
    hits = [
        {
            "title": (r.title or r.url or "").strip(),
            "url": r.url,
            "description": (getattr(r, "description", "") or "")[:500],
            "content": (getattr(r, "content", "") or "")[:4000],
            "category": category,
        }
        for r in res.results
        if r.url
    ]
    return str(res.provider), hits


def research_jurisdiction(ctx: dict[str, str]) -> dict[str, Any]:
    """Blocking. Run category searches in parallel, then extract the best pages."""
    router = _get_router()
    queries = _research_queries(ctx)
    providers: set[str] = set()
    hits: list[dict[str, str]] = []
    seen: set[str] = set()

    with ThreadPoolExecutor(max_workers=len(queries)) as pool:
        futures = {pool.submit(_search_one, router, q, cat, ctx.get("country_code", "")): (q, cat) for q, cat in queries}
        for fut in as_completed(futures):
            q, cat = futures[fut]
            try:
                provider, found = fut.result()
                providers.add(provider)
                for h in found:
                    if h["url"] not in seen:
                        seen.add(h["url"])
                        hits.append(h)
            except WebRouterError as exc:
                log.warning("WebRouter search failed for %s: %s", cat, str(exc)[:160])
            except Exception as exc:
                log.warning("WebRouter search error for %s: %s", cat, str(exc)[:160])

    # Read the top 1-2 pages per category in full.
    to_extract: list[str] = []
    per_cat: dict[str, int] = {}
    for h in hits:
        if per_cat.get(h["category"], 0) < (2 if h["category"] in {"evidence_preservation", "local_support"} else 1):
            per_cat[h["category"]] = per_cat.get(h["category"], 0) + 1
            to_extract.append(h["url"])
    to_extract = to_extract[:7]

    docs: dict[str, str] = {}
    if to_extract:
        try:
            ex = router.extract(to_extract, format="markdown", timeout=EXTRACT_TIMEOUT_S)
            providers.add(f"{ex.provider} (extract)")
            for d in ex.documents:
                if d.content:
                    docs[d.url] = d.content[:6000]
        except WebRouterError as exc:
            log.warning("WebRouter extract failed: %s", str(exc)[:160])

    for h in hits:
        if h["url"] in docs:
            h["content"] = docs[h["url"]]

    return {
        "providers": sorted(providers) or ["unavailable"],
        "queries": [q for q, _ in queries],
        "hits": hits,
    }


_PHONE_RE = re.compile(r"(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b")
_KIND_BY_CATEGORY = {
    "local_support": "support_centre",
    "sane_hospital": "treatment_centre",
    "reporting": "legal_aid",
}


def resources_from_hits(hits: list[dict[str, str]]) -> list[LocalResource]:
    """Offline fallback: real names/links/phones lifted straight from the pages found."""
    out: list[LocalResource] = []
    for h in hits:
        kind = _KIND_BY_CATEGORY.get(h["category"])
        if not kind:
            continue
        text = f"{h.get('description', '')} {h.get('content', '')[:2500]}"
        phone = next(iter(_PHONE_RE.findall(text)), "").strip()
        name = re.split(r"\s[|\-–—]\s", h["title"])[0].strip()[:90]
        if "police" in h["title"].lower():
            kind = "police"
        out.append(LocalResource(name=name or h["url"], kind=kind, phone=phone, url=h["url"], note=h.get("description", "")[:160]))
    return out[:8]


GENERAL_PRESERVATION_RULES = [
    "Keep the original Grabbit recordings untouched. Don't trim, re-save, or re-share edited copies; the SHA-256 fingerprint proves they're unchanged.",
    "If you can, avoid showering, bathing, changing or washing clothes, or brushing teeth before a medical exam. Put clothes you were wearing in a paper bag.",
    "Forensic evidence is collected within a limited time window after an assault. Go for care as soon as you feel able, even if you're unsure about reporting.",
    "In many places evidence can be collected and stored without making a police report right away. Ask the treatment centre how long they keep it.",
    "Write down what you remember, with times and places, while it's fresh. Save messages, call logs and photos of any injuries.",
]


async def generate_legal_packet(lat: float, lon: float, jurisdiction: str = "") -> LegalPacket:
    place = await reverse_geocode(lat, lon) or {}
    resolved = place.get("jurisdiction") or resolve_jurisdiction(lat, lon, jurisdiction)
    ctx = {
        "city": place.get("city", ""),
        "region": place.get("region", ""),
        "country": place.get("country", ""),
        "country_code": place.get("country_code", ""),
        "jurisdiction": resolved,
    }
    baseline = _build_baseline_packet(resolved, lat, lon)

    try:
        research = await asyncio.to_thread(research_jurisdiction, ctx)
    except Exception as exc:
        log.warning("WebRouter research failed: %s", str(exc)[:160])
        research = {"providers": ["unavailable"], "queries": [], "hits": []}

    hits = research["hits"]
    provider_label = "Nimble WebRouter · " + ", ".join(research["providers"])

    if hits:
        packet = await asyncio.to_thread(
            gemini_service.synthesize_legal_packet, resolved, lat, lon, provider_label, hits, baseline
        )
    else:
        packet = baseline.model_copy()

    # If the pages were silent on something, keep the vetted baseline wording.
    def _silent(text: str) -> bool:
        t = (text or "").lower()
        return len(t) < 25 or any(k in t for k in ("do not contain", "does not contain", "not provided", "no information", "not specified", "not mentioned"))

    if _silent(packet.recording_consent_rule):
        packet.recording_consent_rule = baseline.recording_consent_rule
    if _silent(packet.evidence_admissibility_summary):
        packet.evidence_admissibility_summary = baseline.evidence_admissibility_summary
    if not packet.crisis_hotlines:
        packet.crisis_hotlines = baseline.crisis_hotlines
    if not packet.actionable_next_steps:
        packet.actionable_next_steps = baseline.actionable_next_steps

    # Always attach real sources + make sure the new sections are never empty.
    packet.webrouter_provider = provider_label if hits else "baseline_cache"
    packet.webrouter_queries = research["queries"]
    if not packet.local_resources:
        packet.local_resources = resources_from_hits(hits)
    if not packet.evidence_preservation_rules:
        packet.evidence_preservation_rules = GENERAL_PRESERVATION_RULES
    if hits:
        existing = {s.url for s in packet.extracted_sources}
        for h in hits:
            if h["url"] not in existing:
                packet.extracted_sources.append(
                    LegalResourceLink(title=h["title"][:120], url=h["url"], snippet=h.get("description", "")[:220], category=h["category"])
                )
                existing.add(h["url"])
    return packet
