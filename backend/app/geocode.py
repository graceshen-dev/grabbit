"""Reverse geocoding (coordinates -> street address + jurisdiction) via
OpenStreetMap Nominatim. Cached by ~100m grid cell so a moving device
doesn't hammer the service; failures fall back to the bounding-box resolver."""

from __future__ import annotations

from typing import Optional

import httpx

_cache: dict[tuple[float, float], dict[str, str]] = {}
_HEADERS = {"User-Agent": "grabbit-prototype/0.1 (hackathon demo)"}


async def reverse_geocode(lat: float, lon: float) -> Optional[dict[str, str]]:
    key = (round(lat, 3), round(lon, 3))
    if key in _cache:
        return _cache[key]
    try:
        async with httpx.AsyncClient(timeout=4.0, headers=_HEADERS) as client:
            resp = await client.get(
                "https://nominatim.openstreetmap.org/reverse",
                params={"lat": lat, "lon": lon, "format": "jsonv2", "zoom": 18, "addressdetails": 1},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        return None

    addr = data.get("address", {}) or {}
    city = addr.get("city") or addr.get("town") or addr.get("village") or addr.get("municipality") or ""
    region = addr.get("state") or addr.get("province") or ""
    country = addr.get("country") or ""
    street = " ".join(p for p in [addr.get("house_number", ""), addr.get("road", "")] if p).strip()
    place_name = data.get("name") or addr.get("amenity") or addr.get("building") or addr.get("office") or ""

    result = {
        "place_name": place_name,
        "street": street,
        "neighbourhood": addr.get("neighbourhood") or addr.get("suburb") or "",
        "city": city,
        "region": region,
        "country": country,
        "country_code": (addr.get("country_code") or "").upper(),
        "jurisdiction": ", ".join(p for p in [city, region, country] if p),
        "display": data.get("display_name", ""),
    }
    _cache[key] = result
    return result
