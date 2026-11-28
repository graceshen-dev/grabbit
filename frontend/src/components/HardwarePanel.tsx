import React, { useState } from "react";
import { ChevronRight, Cpu } from "lucide-react";
import { api } from "../api";
import type { HardwareStatus } from "../types";

interface Props {
  hardware: HardwareStatus;
  onRefresh: () => Promise<void>;
}

export const HardwarePanel: React.FC<Props> = ({ hardware, onRefresh }) => {
  const [esp32Input, setEsp32Input] = useState(hardware.esp32_base_url);

  return (
    <section className="card" style={{ padding: "4px 16px" }}>
      <details className="disclosure">
        <summary>
          <span className="sum-icon"><Cpu size={16} /></span>
          Clip hardware
          <span className="sum-meta">{hardware.esp32_mode === "PHYSICAL" ? "Connected" : "Digital twin"}</span>
          <span className="chev"><ChevronRight size={16} /></span>
        </summary>
        <div className="disclosure-body stack">
          <p className="hint-text">Test the clip's modes or connect a physical ESP32.</p>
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
