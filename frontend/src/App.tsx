import React, { useCallback, useEffect, useState } from "react";
import { Archive, Rabbit, Shield, Sliders, Wifi } from "lucide-react";
import { api } from "./api";
import { CalibrationView } from "./components/CalibrationView";
import { EvidenceVaultView } from "./components/EvidenceVaultView";
import { LiveGuardView } from "./components/LiveGuardView";
import type {
  AppSnapshot,
  IncidentRecord,
  NearMissLog,
  TriggerEvaluation,
} from "./types";

type TabId = "live" | "calibration" | "vault";

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>("live");
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [nearMisses, setNearMisses] = useState<NearMissLog[]>([]);
  const [lastEval, setLastEval] = useState<TriggerEvaluation | null>(null);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const refreshAll = useCallback(async () => {
    try {
      const [stateRes, incRes, nmRes] = await Promise.all([
        api.getState(),
        api.listIncidents(),
        api.getNearMisses(),
      ]);
      setSnapshot(stateRes);
      setIncidents(incRes);
      setNearMisses(nmRes);
      if (stateRes.standby_buffer.last_evaluation) {
        setLastEval(stateRes.standby_buffer.last_evaluation);
      }
      setError("");
    } catch {
      setError("Backend offline — start FastAPI on port 8000.");
    }
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${window.location.host}/ws/live`);
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "hardware_status" && msg.hardware) {
          setSnapshot((prev) => (prev ? { ...prev, hardware: msg.hardware } : prev));
        } else if (msg.type === "gps_update" && msg.gps) {
          setSnapshot((prev) => (prev ? { ...prev, gps: msg.gps } : prev));
        } else if (msg.type === "standby_eval") {
          setLastEval(msg.evaluation);
          setSnapshot((prev) =>
            prev ? { ...prev, standby_buffer: msg.standby_buffer } : prev
          );
          refreshAll();
        } else if (msg.type === "incident_created" || msg.type === "incident_updated") {
          refreshAll();
        }
      } catch {
        // ignore ping
      }
    };
    return () => ws.close();
  }, [refreshAll]);

  const activeIncident =
    incidents.find((i) => i.id === snapshot?.active_incident_id) ?? null;
  const isAlert = snapshot?.hardware.state === "HIGH_ALERT";

  const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="device-stage">
      <div className="phone-frame">
        <div className="phone-screen">
          <div className="phone-statusbar">
            <span>{timeStr}</span>
            <div className="dynamic-island" />
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <Wifi size={12} /> 5G
            </span>
          </div>

          <header className="phone-header">
            <div className="brand-row">
              <div className="brand-icon">
                <Rabbit size={20} />
              </div>
              <h1 className="brand-title">Grabbit</h1>
            </div>

            <span className={`status-pill ${isAlert ? "alert" : ""}`}>
              <span className={`led-dot ${snapshot?.hardware.led_color ?? "GREEN"}`} />
              {isAlert ? "Alert" : "Standby"}
            </span>
          </header>

          <main className="phone-scroll">
            {error && (
              <div className="card card-yellow">
                <strong>{error}</strong>
              </div>
            )}

            {snapshot && tab === "live" && (
              <LiveGuardView
                hardware={snapshot.hardware}
                gps={snapshot.gps}
                buffer={snapshot.standby_buffer}
                config={snapshot.trigger_config}
                activeIncident={activeIncident}
                lastEval={lastEval}
                onRefresh={refreshAll}
                onOpenVault={(id) => {
                  if (id) setSelectedIncidentId(id);
                  setTab("vault");
                }}
              />
            )}

            {snapshot && tab === "calibration" && (
              <CalibrationView
                config={snapshot.trigger_config}
                nearMisses={nearMisses}
                onRefresh={refreshAll}
              />
            )}

            {tab === "vault" && (
              <EvidenceVaultView
                incidents={incidents}
                selectedId={selectedIncidentId}
                onSelect={(id) => setSelectedIncidentId(id)}
                onRefresh={refreshAll}
              />
            )}
          </main>

          <nav className="bottom-nav" aria-label="Phone navigation">
            <button
              className={`tab-btn ${tab === "live" ? "active" : ""}`}
              onClick={() => setTab("live")}
            >
              <Shield size={16} /> Guard
            </button>
            <button
              className={`tab-btn ${tab === "calibration" ? "active" : ""}`}
              onClick={() => setTab("calibration")}
            >
              <Sliders size={16} /> Tune
            </button>
            <button
              className={`tab-btn ${tab === "vault" ? "active" : ""}`}
              onClick={() => setTab("vault")}
            >
              <Archive size={16} /> Vault ({incidents.length})
            </button>
          </nav>

          <div className="home-indicator-bar">
            <div className="home-indicator" />
          </div>
        </div>
      </div>
    </div>
  );
};

export default App;
