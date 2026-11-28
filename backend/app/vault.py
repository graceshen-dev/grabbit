from __future__ import annotations

import asyncio
import hashlib
import json
from pathlib import Path
from typing import Optional
import httpx

from .config import settings
from .firebase_store import upload_incident_sync
from .models import HashVerificationResult, IncidentRecord, NearMissLog, TriggerConfig


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> Optional[str]:
    if not path.exists():
        return None
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def compute_manifest_hash(record: IncidentRecord) -> str:
    canonical_payload = {
        "id": record.id,
        "created_at": record.created_at,
        "trigger_source": record.trigger_source,
        "trigger_reason": record.trigger_reason,
        "matched_cue": record.matched_cue,
        "gps_trail": [g.model_dump() for g in record.gps_trail],
        "audio_sha256": record.audio_sha256,
        "video_sha256": record.video_sha256,
    }
    raw = json.dumps(canonical_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return sha256_bytes(raw)


class EvidenceVault:
    """Tamper-resistant local SHA-256 vault with optional Supabase sync."""

    def __init__(self) -> None:
        self.vault_dir = settings.vault_dir
        self.media_dir = self.vault_dir / "media"
        self.media_dir.mkdir(parents=True, exist_ok=True)
        self.incidents_path = self.vault_dir / "incidents.json"
        self.nearmiss_path = self.vault_dir / "near_misses.json"
        self.config_path = self.vault_dir / "trigger_config.json"

    def load_config(self) -> TriggerConfig:
        if self.config_path.exists():
            try:
                return TriggerConfig.model_validate_json(self.config_path.read_text(encoding="utf-8"))
            except Exception:
                pass
        cfg = TriggerConfig()
        self.save_config(cfg)
        return cfg

    def save_config(self, cfg: TriggerConfig) -> TriggerConfig:
        self.config_path.write_text(cfg.model_dump_json(indent=2), encoding="utf-8")
        return cfg

    def list_near_misses(self) -> list[NearMissLog]:
        if not self.nearmiss_path.exists():
            return []
        try:
            raw = json.loads(self.nearmiss_path.read_text(encoding="utf-8"))
            return [NearMissLog.model_validate(item) for item in raw]
        except Exception:
            return []

    def add_near_miss(self, entry: NearMissLog) -> list[NearMissLog]:
        items = self.list_near_misses()
        items.append(entry)
        items = items[-100:]
        self.nearmiss_path.write_text(
            json.dumps([i.model_dump() for i in items], indent=2),
            encoding="utf-8",
        )
        return items

    def update_near_miss_label(self, log_id: str, label: str) -> Optional[NearMissLog]:
        items = self.list_near_misses()
        updated = None
        for item in items:
            if item.id == log_id:
                item.user_label = label  # type: ignore[assignment]
                updated = item
                break
        if updated:
            self.nearmiss_path.write_text(
                json.dumps([i.model_dump() for i in items], indent=2),
                encoding="utf-8",
            )
        return updated

    def list_incidents(self) -> list[IncidentRecord]:
        if not self.incidents_path.exists():
            return []
        try:
            raw = json.loads(self.incidents_path.read_text(encoding="utf-8"))
            records = [IncidentRecord.model_validate(item) for item in raw]
            return sorted(records, key=lambda r: r.created_at, reverse=True)
        except Exception:
            return []

    def get_incident(self, incident_id: str) -> Optional[IncidentRecord]:
        for rec in self.list_incidents():
            if rec.id == incident_id:
                return rec
        return None

    def save_incident(self, record: IncidentRecord) -> IncidentRecord:
        record.manifest_sha256 = compute_manifest_hash(record)
        records = [r for r in self.list_incidents() if r.id != record.id]
        records.insert(0, record)
        self.incidents_path.write_text(
            json.dumps([r.model_dump() for r in records], indent=2),
            encoding="utf-8",
        )
        return record

    def save_media_file(self, incident_id: str, filename: str, data: bytes) -> tuple[str, str]:
        safe_name = f"{incident_id}_{Path(filename).name}"
        target = self.media_dir / safe_name
        target.write_bytes(data)
        digest = sha256_bytes(data)
        return safe_name, digest

    def read_media_bytes(self, stored_filename: str) -> Optional[bytes]:
        target = self.media_dir / Path(stored_filename).name
        if not target.exists():
            return None
        return target.read_bytes()

    def verify_incident(self, incident_id: str) -> Optional[HashVerificationResult]:
        record = self.get_incident(incident_id)
        if not record:
            return None

        audio_match: Optional[bool] = None
        if record.audio_file and record.audio_sha256:
            actual_audio = sha256_file(self.media_dir / record.audio_file)
            audio_match = actual_audio == record.audio_sha256

        video_match: Optional[bool] = None
        if record.video_file and record.video_sha256:
            actual_video = sha256_file(self.media_dir / record.video_file)
            video_match = actual_video == record.video_sha256

        computed_manifest = compute_manifest_hash(record)
        manifest_match = computed_manifest == record.manifest_sha256

        verified = manifest_match and (audio_match is not False) and (video_match is not False)
        return HashVerificationResult(
            incident_id=incident_id,
            verified=verified,
            audio_match=audio_match,
            video_match=video_match,
            manifest_match=manifest_match,
            expected_manifest_sha256=record.manifest_sha256,
            computed_manifest_sha256=computed_manifest,
        )

    async def sync_to_cloud(self, record: IncidentRecord) -> None:
        """Mirror a sealed incident to every configured cloud vault."""
        await asyncio.gather(
            self.sync_to_firebase(record),
            self.sync_to_supabase(record),
            return_exceptions=True,
        )

    async def sync_to_firebase(self, record: IncidentRecord) -> bool:
        if not settings.has_firebase:
            return False
        media: dict[str, bytes] = {}
        for fname in [record.audio_file, record.video_file]:
            if fname:
                blob = self.read_media_bytes(fname)
                if blob:
                    media[fname] = blob
        try:
            result = await asyncio.to_thread(upload_incident_sync, record.model_dump(), media)
        except Exception as exc:
            result = {"synced": False, "error": str(exc)}
        if not result:
            return False
        # Re-read so we don't clobber media/GPS attached while uploading.
        latest = self.get_incident(record.id) or record
        latest.extra = {**latest.extra, "firebase": result}
        self.save_incident(latest)
        return bool(result.get("synced"))

    async def sync_to_supabase(self, record: IncidentRecord) -> bool:
        if not settings.has_supabase:
            return False

        headers = {
            "apikey": settings.supabase_service_key,
            "Authorization": f"Bearer {settings.supabase_service_key}",
        }
        base = settings.supabase_url.rstrip("/")
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                for fname in [record.audio_file, record.video_file]:
                    if not fname:
                        continue
                    blob = self.read_media_bytes(fname)
                    if blob:
                        await client.post(
                            f"{base}/storage/v1/object/{settings.supabase_bucket}/{fname}",
                            headers={**headers, "x-upsert": "true"},
                            content=blob,
                        )
                await client.post(
                    f"{base}/rest/v1/incidents",
                    headers={**headers, "Content-Type": "application/json", "Prefer": "resolution=merge-duplicates"},
                    json={
                        "id": record.id,
                        "created_at": record.created_at,
                        "manifest_sha256": record.manifest_sha256,
                        "payload": record.model_dump(),
                    },
                )
            record.supabase_synced = True
            self.save_incident(record)
            return True
        except Exception:
            return False


vault = EvidenceVault()
