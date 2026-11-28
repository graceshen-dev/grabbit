import React, { useState } from "react";
import { ChevronRight, Cpu } from "lucide-react";
import { api } from "../api";
import type { HardwareStatus } from "../types";

interface Props {
  hardware: HardwareStatus;
  onRefresh: () => Promise<void>;
}

const BLE_LABEL: Record<string, string> = {
  off: "Bluetooth off",
  starting: "Starting Bluetooth…",
  scanning: "Looking for clip…",
  connecting: "Connecting…",
  connected: "Clip connected",
  error: "Bluetooth problem",
};

export const HardwarePanel: React.FC<Props> = ({ hardware, onRefresh }) => {
  const [esp32Input, setEsp32Input] = useState(hardware.esp32_base_url);

  return (
    <section className="card" style={{ padding: "4px 16px" }}>
      <details className="disclosure">
        <summary>
          <span className="sum-icon"><Cpu size={16} /></span>
          Clip hardware
          <span className="sum-meta">{BLE_LABEL[hardware.ble_state ?? "off"]}</span>
          <span className="chev"><ChevronRight size={16} /></span>
        </summary>
        <div className="disclosure-body stack">
          <div className={`ble-status ble-${hardware.ble_state ?? "off"}`} role="status">
            <span className="ble-dot" aria-hidden="true" />
            <div style={{ minWidth: 0 }}>
              <strong>{BLE_LABEL[hardware.ble_state ?? "off"]}</strong>
              <span>
                {hardware.ble_state === "connected"
                  ? hardware.ble_last_packet
                    ? `Last from clip: ${hardware.ble_last_packet}`
                    : `${hardware.ble_device || "SafetyClip"} over Bluetooth`
                  : hardware.ble_state === "error"
                  ? hardware.ble_error
                  : "Turn the clip on. Tap the yellow button 3 times (or hold it) for an alert."}
              </span>
            </div>
          </div>
          <p className="hint-text">Test the clip's modes below.</p>
          <div className="row-3">
            <button
              className="btn btn-secondary btn-sm btn-block"
              aria-pressed={hardware.stealth_mode}
              onClick={() => api.sendEsp32Mode("stealth", !hardware.stealth_mode).then(onRefresh)}
            >
              Stealth
            </button>
            <button className="btn btn-secondary btn-sm btn-block" onClick={() => api.sendEsp32Mode("standby").then(onRefresh)}>
              Standby
            </button>
            <button
              className="btn btn-secondary btn-sm btn-block"
              style={{ color: "var(--berry-deep)" }}
              onClick={() => api.sendEsp32Mode("high-alert").then(onRefresh)}
            >
              Alert
            </button>
          </div>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              api.configureEsp32(esp32Input).then(onRefresh);
            }}
          >
            <label htmlFor="esp-input" className="sr-only">ESP32 address</label>
            <input
              id="esp-input"
              className="input mono"
              style={{ fontSize: "0.8rem" }}
              placeholder="http://192.168.1.42"
              value={esp32Input}
              onChange={(e) => setEsp32Input(e.target.value)}
            />
            <button type="submit" className="btn btn-secondary btn-sm">Connect</button>
          </form>
        </div>
      </details>
    </section>
  );
};
