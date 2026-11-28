from __future__ import annotations

import asyncio
from typing import Awaitable, Callable, Optional
import httpx

from .config import settings
from .models import AlertState, HardwareStatus, utc_now_iso


BroadcastFn = Callable[[dict], Awaitable[None]]


class HardwareSyncManager:
    """Manages bidirectional state sync between ESP32 hardware and Edge Gateway.

    Rules:
    - stealth_mode=True : NO LED glow (OFF)
    - STANDBY           : Green LED (unless stealth); mic_on=True, camera_on=False
    - HIGH_ALERT        : Red LED (unless stealth); mic_on=True, camera_on=True
    """

    def __init__(self) -> None:
        self.status = HardwareStatus(
            esp32_base_url=settings.esp32_base_url.strip(),
            esp32_mode="PHYSICAL" if settings.esp32_base_url.strip() else "DIGITAL_TWIN",
        )
        self._broadcaster: Optional[BroadcastFn] = None
        self._lock = asyncio.Lock()

    def set_broadcaster(self, fn: BroadcastFn) -> None:
        self._broadcaster = fn

    async def _emit(self, event_type: str = "hardware_status") -> None:
        if self._broadcaster:
            await self._broadcaster(
                {
                    "type": event_type,
                    "hardware": self.status.model_dump(),
                }
            )

    def _compute_led(self, state: AlertState, stealth: bool) -> str:
        if stealth:
            return "OFF"
        return "RED" if state == AlertState.HIGH_ALERT else "GREEN"

    def _apply_device_outputs_locked(self, state: AlertState, stealth: bool) -> None:
        self.status.state = state
        self.status.stealth_mode = stealth
        self.status.led_color = self._compute_led(state, stealth)
        self.status.mic_on = True
        self.status.camera_on = state == AlertState.HIGH_ALERT

    async def configure_esp32_url(self, base_url: str) -> HardwareStatus:
        cleaned = base_url.strip().rstrip("/")
        async with self._lock:
            self.status.esp32_base_url = cleaned
            self.status.esp32_mode = "PHYSICAL" if cleaned else "DIGITAL_TWIN"
            self.status.esp32_connected = False
            self.status.last_updated = utc_now_iso()

        if cleaned:
            await self.poll_physical_esp32()
        else:
            await self._emit()
        return self.status

    async def poll_physical_esp32(self) -> HardwareStatus:
        url = self.status.esp32_base_url
        if not url:
            return self.status
        try:
            async with httpx.AsyncClient(timeout=2.0) as client:
                resp = await client.get(f"{url}/status")
                resp.raise_for_status()
                payload = resp.json()
            async with self._lock:
                self.status.esp32_connected = True
                self.status.esp32_mode = "PHYSICAL"
                remote_state = AlertState(payload.get("state", self.status.state.value))
                remote_stealth = bool(payload.get("stealth", self.status.stealth_mode))
                self._apply_device_outputs_locked(remote_state, remote_stealth)
                self.status.last_updated = utc_now_iso()
        except Exception:
            async with self._lock:
                self.status.esp32_connected = False
                self.status.last_updated = utc_now_iso()
        await self._emit()
        return self.status

    async def _push_to_esp32(self, path: str) -> bool:
        url = self.status.esp32_base_url
        if not url:
            return False
        try:
            async with httpx.AsyncClient(timeout=2.0) as client:
                resp = await client.post(f"{url}{path}")
                resp.raise_for_status()
            async with self._lock:
                self.status.esp32_connected = True
            return True
        except Exception:
            async with self._lock:
                self.status.esp32_connected = False
            return False

    async def set_state(self, state: AlertState, source: str = "gateway") -> HardwareStatus:
        async with self._lock:
            self._apply_device_outputs_locked(state, self.status.stealth_mode)
            self.status.last_transition_source = source
            self.status.last_updated = utc_now_iso()

        if self.status.esp32_base_url and not source.startswith("esp32"):
            endpoint = "/high-alert" if state == AlertState.HIGH_ALERT else "/standby"
            await self._push_to_esp32(endpoint)

        await self._emit()
        return self.status

    async def set_stealth(self, enabled: bool, source: str = "gateway") -> HardwareStatus:
        async with self._lock:
            self._apply_device_outputs_locked(self.status.state, enabled)
            self.status.last_transition_source = source
            self.status.last_updated = utc_now_iso()

        if self.status.esp32_base_url and not source.startswith("esp32"):
            await self._push_to_esp32(f"/stealth?enabled={'true' if enabled else 'false'}")

        await self._emit()
        return self.status

    async def update_sensors(
        self,
        mic_connected: Optional[bool] = None,
        webcam_connected: Optional[bool] = None,
        mic_source: Optional[str] = None,
        webcam_source: Optional[str] = None,
    ) -> HardwareStatus:
        async with self._lock:
            if mic_connected is not None:
                self.status.mic_connected = mic_connected
            if webcam_connected is not None:
                self.status.webcam_connected = webcam_connected
            if mic_source:
                self.status.mic_source = mic_source
            if webcam_source:
                self.status.webcam_source = webcam_source
            self.status.last_updated = utc_now_iso()
        await self._emit()
        return self.status


hardware_manager = HardwareSyncManager()
