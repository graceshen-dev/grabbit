from __future__ import annotations

import asyncio
from typing import Any
from web_router import WebRouter

from .gemini_service import gemini_service
from .models import LegalPacket, LegalResourceLink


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


def _query_webrouter_sync(jurisdiction: str, lat: float | None = None, lon: float | None = None) -> tuple[str, list[dict[str, str]]]:
    near = f" near {lat:.4f},{lon:.4f}" if lat is not None and lon is not None else ""
    queries = [
        (f"{jurisdiction} recording conversation consent law criminal code evidence admissibility", "recording_law"),
        (f"sexual assault treatment centre SANE hospital{near} {jurisdiction} 24 hour crisis line", "sane_hospital"),
    ]
    extracted_docs: list[dict[str, str]] = []
    provider_used = "unavailable"

    with WebRouter() as router:
        urls_with_cat: list[tuple[str, str]] = []
        seen: set[str] = set()
        for q, cat in queries:
            try:
                search_res = router.search(q, max_results=2, timeout=8.0)
                provider_used = str(search_res.provider)
                for item in search_res.results:
                    url = getattr(item, "url", None)
                    if url and url not in seen:
                        seen.add(url)
                        urls_with_cat.append((url, cat))
            except Exception:
                continue

        if urls_with_cat:
            target_urls = [u for u, _ in urls_with_cat[:4]]
            cat_map = {u: c for u, c in urls_with_cat}
            try:
                pages = router.extract(target_urls, format="markdown", timeout=15.0)
                provider_used = f"{provider_used} + {pages.provider}"
                for doc in pages.documents:
                    extracted_docs.append(
                        {
                            "title": doc.title or doc.url,
                            "url": doc.url,
                            "content": doc.content or "",
                            "category": cat_map.get(doc.url, "evidence_guide"),
                        }
                    )
            except Exception:
                pass

    return provider_used, extracted_docs


async def generate_legal_packet(lat: float, lon: float, jurisdiction: str = "") -> LegalPacket:
    resolved = resolve_jurisdiction(lat, lon, jurisdiction)
    baseline = _build_baseline_packet(resolved, lat, lon)

    try:
        provider_used, extracted_docs = await asyncio.to_thread(_query_webrouter_sync, resolved, lat, lon)
    except Exception:
        provider_used, extracted_docs = "baseline_cache", []

    if not extracted_docs:
        return baseline

    return await asyncio.to_thread(
        gemini_service.synthesize_legal_packet,
        resolved,
        lat,
        lon,
        provider_used,
        extracted_docs,
        baseline,
    )
