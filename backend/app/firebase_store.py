"""Firebase cloud vault: mirrors sealed incident media to Cloud Storage and
incident manifests to Firestore. Fully optional — when credentials are not
configured every call is a no-op and the local SHA-256 vault keeps working."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Optional

from .config import settings
from .models import utc_now_iso

log = logging.getLogger("grabbit.firebase")

_app: Any = None
_init_error: Optional[str] = None


def _get_app() -> Any:
    global _app, _init_error
    if _app is not None or _init_error is not None:
        return _app
    if not settings.has_firebase:
        _init_error = "not_configured"
        return None
    try:
        import firebase_admin
        from firebase_admin import credentials

        cred = credentials.Certificate(str(Path(settings.firebase_credentials_path).expanduser()))
        _app = firebase_admin.initialize_app(
            cred,
            {
                "storageBucket": settings.firebase_storage_bucket,
                **({"projectId": settings.firebase_project_id} if settings.firebase_project_id else {}),
            },
        )
    except Exception as exc:  # bad path, bad JSON, missing package
        _init_error = str(exc)
        log.warning("Firebase disabled: %s", exc)
        _app = None
    return _app


def firebase_status() -> dict[str, Any]:
    app = _get_app()
    return {
        "configured": settings.has_firebase,
        "connected": app is not None,
        "bucket": settings.firebase_storage_bucket or None,
        "error": None if app is not None or _init_error == "not_configured" else _init_error,
    }


def upload_incident_sync(record_payload: dict[str, Any], media: dict[str, bytes]) -> Optional[dict[str, Any]]:
    """Blocking upload; call through asyncio.to_thread.

    Uploads each media blob to `incidents/{id}/{filename}` in Cloud Storage and
    writes the incident manifest to Firestore `incidents/{id}` (plus a GPS
    trail subcollection-friendly array). Returns sync metadata or None.
    """
    app = _get_app()
    if app is None:
        return None

    from firebase_admin import firestore, storage

    incident_id = record_payload["id"]
    bucket = storage.bucket(app=app)
    storage_paths: dict[str, str] = {}

    for filename, blob in media.items():
        path = f"incidents/{incident_id}/{filename}"
        obj = bucket.blob(path)
        content_type = "video/webm" if "video" in filename or filename.endswith(".webm") else "audio/wav"
        obj.metadata = {
            "incident_id": incident_id,
            "manifest_sha256": record_payload.get("manifest_sha256") or "",
        }
        obj.upload_from_string(blob, content_type=content_type)
        storage_paths[filename] = f"gs://{bucket.name}/{path}"

    db = firestore.client(app=app)
    doc = {
        "id": incident_id,
        "created_at": record_payload.get("created_at"),
        "status": record_payload.get("status"),
        "trigger_source": record_payload.get("trigger_source"),
        "trigger_reason": record_payload.get("trigger_reason"),
        "matched_cue": record_payload.get("matched_cue"),
        "audio_sha256": record_payload.get("audio_sha256"),
        "video_sha256": record_payload.get("video_sha256"),
        "manifest_sha256": record_payload.get("manifest_sha256"),
        "gps_trail": record_payload.get("gps_trail", []),
        "storage_paths": storage_paths,
        "payload": record_payload,
        "synced_at": utc_now_iso(),
    }
    db.collection("incidents").document(incident_id).set(doc, merge=True)

    return {"synced": True, "synced_at": doc["synced_at"], "storage_paths": storage_paths}
