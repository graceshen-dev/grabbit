from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


ROOT_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=[str(ROOT_DIR / ".env"), str(BACKEND_DIR / ".env")],
        env_file_encoding="utf-8",
        extra="ignore",
    )

    gemini_api_key: str = ""
    grabbit_trigger_model: str = "gemini-3.5-flash-lite"
    grabbit_analysis_model: str = "gemini-4-hydrogen"

    nimble_api_key: str = ""
    tavily_api_key: str = ""
    exa_api_key: str = ""

    esp32_base_url: str = ""
    # Bluetooth LE clip (see hardware/main/config.h)
    ble_enabled: bool = True
    ble_device_name: str = "SafetyClip"
    esp32_ws_url: str = ""

    default_lat: float = 43.4775
    default_lon: float = -80.5489
    default_jurisdiction: str = "Waterloo, Ontario, Canada"

    supabase_url: str = ""
    supabase_service_key: str = ""
    supabase_bucket: str = "grabbit-evidence"

    firebase_credentials_path: str = ""
    firebase_storage_bucket: str = ""
    firebase_project_id: str = ""

    enable_local_devices: bool = False
    audio_chunk_seconds: int = 6
    standby_buffer_chunks: int = 3

    data_dir: Path = BACKEND_DIR / "data"

    @property
    def vault_dir(self) -> Path:
        return self.data_dir / "vault"

    @property
    def has_gemini_key(self) -> bool:
        key = (self.gemini_api_key or "").strip()
        return bool(key) and key != "your_gemini_api_key_here"

    @property
    def has_firebase(self) -> bool:
        return bool(self.firebase_credentials_path.strip() and self.firebase_storage_bucket.strip())

    @property
    def has_supabase(self) -> bool:
        return bool(self.supabase_url.strip() and self.supabase_service_key.strip())


settings = Settings()
settings.data_dir.mkdir(parents=True, exist_ok=True)
settings.vault_dir.mkdir(parents=True, exist_ok=True)
