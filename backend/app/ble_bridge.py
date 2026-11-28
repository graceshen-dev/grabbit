"""Bluetooth LE bridge between the SafetyClip (hardware/main firmware) and the Grabbit gateway.

Runs as its own process (`python -m app.ble_bridge`), started by the backend, so a
macOS Bluetooth-permission crash can never take the API down with it.

Protocol (hardware/main/config.h, ble.cpp, mode.h):
  service  12345678-1234-1234-1234-1234567890ab
  STATUS   ...90ad  notify/read  4 bytes: [mode, stealth, source, seq]
  CMD      ...90ac  write        1 byte : mode
  mode   0=STEALTH 1=STANDBY 2=HIGH_ALERT
  source 0=BOOT 1=MODE_BTN 2=PANIC_BTN 3=APP
The clip only *notifies* for button presses; app writes update it silently.

Clip -> app : packets are forwarded to POST /api/hardware/esp32-event
App -> clip : the gateway's /ws/live hardware updates are written to CMD
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
from typing import Optional

import httpx
import websockets
from bleak import BleakClient, BleakScanner

SERVICE_UUID = "12345678-1234-1234-1234-1234567890ab"
CMD_UUID = "12345678-1234-1234-1234-1234567890ac"
STATUS_UUID = "12345678-1234-1234-1234-1234567890ad"

MODE_STEALTH, MODE_STANDBY, MODE_HIGH_ALERT = 0, 1, 2
MODE_NAMES = {0: "stealth", 1: "standby", 2: "high_alert"}
SOURCE_NAMES = {0: "boot", 1: "mode_button", 2: "panic_button", 3: "app"}

GATEWAY = os.environ.get("GRABBIT_GATEWAY", "http://127.0.0.1:8000")
DEVICE_NAME = os.environ.get("GRABBIT_BLE_NAME", "SafetyClip")
SCAN_TIMEOUT_S = 8.0

log = logging.getLogger("grabbit.ble")


def parse_packet(data: bytes | bytearray) -> Optional[dict]:
    """[mode, stealth, source, seq] -> dict, or None if malformed."""
    if len(data) < 4 or data[0] > 2:
        return None
    return {
        "mode": data[0],
        "stealth": bool(data[1]),
        "source": data[2],
        "seq": data[3],
        "mode_name": MODE_NAMES.get(data[0], "?"),
        "source_name": SOURCE_NAMES.get(data[2], "?"),
    }


def packet_to_event(pkt: dict) -> dict:
    """Map a clip packet onto the gateway's existing /api/hardware/esp32-event body."""
    src = "esp32_ble_panic" if pkt["source"] == 2 else "esp32_ble"
    if pkt["mode"] == MODE_HIGH_ALERT:
        return {"mode": "high-alert", "source": src}
    # STANDBY or STEALTH: end any alert and set stealth to the clip's flag.
    return {"state": "STANDBY", "stealth": pkt["stealth"], "source": src}


def desired_clip_mode(hardware: dict) -> int:
    """What the clip should show for the app's current state."""
    if hardware.get("state") == "HIGH_ALERT":
        return MODE_HIGH_ALERT
    return MODE_STEALTH if hardware.get("stealth_mode") else MODE_STANDBY


class ClipBridge:
    def __init__(self) -> None:
        self.http = httpx.AsyncClient(base_url=GATEWAY, timeout=10.0)
        self.client: Optional[BleakClient] = None
        self.clip_mode: Optional[int] = None
        self.last_seq: Optional[int] = None
        self.write_lock = asyncio.Lock()
        self.stopping = asyncio.Event()

    # ---- status reporting -------------------------------------------------
    async def report(self, state: str, device: str = "", error: str = "", packet: str = "") -> None:
        key = (state, device, error, packet)
        now = asyncio.get_running_loop().time()
        # Skip repeats, but re-send every 10 s so a restarted gateway relearns the link state.
        if key == getattr(self, "_last_report", None) and now - getattr(self, "_last_report_at", 0) < 10:
            return
        self._last_report = key
        self._last_report_at = now
        try:
            await self.http.post(
                "/api/ble/status",
                json={"state": state, "device": device, "error": error, "last_packet": packet},
            )
        except Exception:
            pass  # gateway may be restarting

    # ---- clip -> app ------------------------------------------------------
    async def handle_packet(self, data: bytearray, initial: bool = False) -> None:
        pkt = parse_packet(data)
        if not pkt:
            log.warning("Ignoring malformed packet %s", bytes(data).hex())
            return
        self.clip_mode = pkt["mode"]
        summary = f"{pkt['mode_name']} · stealth {'on' if pkt['stealth'] else 'off'} · {pkt['source_name']} · #{pkt['seq']}"
        log.info("Clip packet: %s", summary)
        await self.report("connected", DEVICE_NAME, packet=summary)

        if pkt["seq"] == self.last_seq and not initial:
            return  # duplicate notify
        self.last_seq = pkt["seq"]
        if pkt["source"] == 3:
            return  # change the app itself requested; nothing to forward
        if initial and pkt["mode"] != MODE_HIGH_ALERT:
            # On connect, the app is the source of truth unless the clip is already alerting.
            await self.sync_clip_to_app()
            return
        try:
            await self.http.post("/api/hardware/esp32-event", json=packet_to_event(pkt))
        except Exception as exc:
            log.warning("Couldn't forward clip event: %s", exc)

    # ---- app -> clip ------------------------------------------------------
    async def write_mode(self, mode: int) -> None:
        client = self.client
        if not client or not client.is_connected or mode == self.clip_mode:
            return
        async with self.write_lock:
            try:
                await client.write_gatt_char(CMD_UUID, bytes([mode]), response=True)
                self.clip_mode = mode
                log.info("Wrote mode %s to clip", MODE_NAMES[mode])
            except Exception as exc:
                log.warning("Write to clip failed: %s", exc)

    async def sync_clip_to_app(self) -> None:
        try:
            hw = (await self.http.get("/api/hardware/status")).json()
            await self.write_mode(desired_clip_mode(hw))
        except Exception:
            pass

    async def follow_app(self) -> None:
        """Mirror app-side changes (manual trigger, stop, stealth) onto the clip."""
        ws_url = GATEWAY.replace("http", "ws", 1) + "/ws/live"
        while not self.stopping.is_set():
            try:
                async with websockets.connect(ws_url, open_timeout=5) as ws:
                    async for raw in ws:
                        msg = json.loads(raw)
                        hw = msg.get("hardware")
                        if not hw:
                            continue
                        if str(hw.get("last_transition_source", "")).startswith("esp32"):
                            continue  # came from the clip; don't echo it back
                        await self.write_mode(desired_clip_mode(hw))
            except Exception:
                await asyncio.sleep(2)

    # ---- connection loop --------------------------------------------------
    async def find_clip(self):
        found = await BleakScanner.discover(timeout=SCAN_TIMEOUT_S, return_adv=True)
        for device, adv in found.values():
            name = device.name or adv.local_name or ""
            if name == DEVICE_NAME or SERVICE_UUID in [u.lower() for u in (adv.service_uuids or [])]:
                log.info("Found %s (signal %s dBm)", name or device.address, adv.rssi)
                return device
        log.info("No %s yet (%d Bluetooth devices nearby); scanning again", DEVICE_NAME, len(found))
        return None

    async def run(self) -> None:
        asyncio.create_task(self.follow_app())
        backoff = 2.0
        while not self.stopping.is_set():
            await self.report("scanning", DEVICE_NAME)
            try:
                device = await self.find_clip()
            except Exception as exc:  # Bluetooth off / permission denied
                msg = str(exc) or type(exc).__name__
                log.error("Bluetooth unavailable: %s", msg)
                await self.report("error", DEVICE_NAME, error=msg[:200])
                await asyncio.sleep(10)
                continue
            if device is None:
                await asyncio.sleep(2)
                continue

            await self.report("connecting", device.name or DEVICE_NAME)
            disconnected = asyncio.Event()
            try:
                async with BleakClient(device, disconnected_callback=lambda _c: disconnected.set()) as client:
                    self.client = client
                    self.last_seq = None
                    backoff = 2.0
                    log.info("Connected to %s", device.name or device.address)
                    await self.report("connected", device.name or DEVICE_NAME)
                    await client.start_notify(
                        STATUS_UUID, lambda _s, data: asyncio.create_task(self.handle_packet(data))
                    )
                    await self.handle_packet(await client.read_gatt_char(STATUS_UUID), initial=True)
                    while not disconnected.is_set():
                        try:
                            await asyncio.wait_for(disconnected.wait(), timeout=10)
                        except asyncio.TimeoutError:
                            last = (getattr(self, "_last_report", None) or ("", "", "", ""))[3]
                            await self.report("connected", device.name or DEVICE_NAME, packet=last)
            except Exception as exc:
                log.warning("Clip connection error: %s", exc)
                await self.report("error", device.name or DEVICE_NAME, error=str(exc)[:200])
            finally:
                self.client = None
                self.clip_mode = None
            log.info("Clip disconnected; searching again")
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 15.0)


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="[ble] %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # its INFO lines are noisy (and can carry keys)
    bridge = ClipBridge()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, bridge.stopping.set)
        except NotImplementedError:
            pass
    runner = asyncio.create_task(bridge.run())
    await bridge.stopping.wait()
    runner.cancel()
    await bridge.report("off")


if __name__ == "__main__":
    asyncio.run(main())
