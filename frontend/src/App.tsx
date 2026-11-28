import React, { useCallback, useEffect, useRef, useState } from "react";
import { Archive, Bluetooth, BluetoothConnected, Camera, CloudOff, Home, MapPin, Mic, Settings, Vibrate, Wifi } from "lucide-react";
import { api } from "./api";
import { CalibrationView } from "./components/CalibrationView";
import { EvidenceVaultView } from "./components/EvidenceVaultView";
import { HardwarePanel } from "./components/HardwarePanel";
import { LiveGuardView, type GpsStatus, type GuardSection } from "./components/LiveGuardView";
import type { AppSnapshot, IncidentRecord, NearMissLog, TriggerEvaluation } from "./types";

type TabId = "home" | "listen" | "map" | "vault" | "settings";

const GUARD_TABS: TabId[] = ["home", "listen", "map"];

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>("home");
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [nearMisses, setNearMisses] = useState<NearMissLog[]>([]);
  const [lastEval, setLastEval] = useState<TriggerEvaluation | null>(null);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [gpsStatus, setGpsStatus] = useState<GpsStatus>("pending");
  const [capture, setCapture] = useState({ mic: false, camera: false });

  const refreshAll = useCallback(async () => {
    try {
      const [stateRes, incRes, nmRes] = await Promise.all([api.getState(), api.listIncidents(), api.getNearMisses()]);
      setSnapshot(stateRes);
      setIncidents(incRes);
      setNearMisses(nmRes);
      if (stateRes.standby_buffer.last_evaluation) setLastEval(stateRes.standby_buffer.last_evaluation);
      setError("");
    } catch {
      setError("Start the backend on port 8000, then this will reconnect.");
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
          setSnapshot((prev) => (prev ? { ...prev, gps: msg.gps, place: msg.place ?? prev.place } : prev));
        } else if (msg.type === "standby_eval") {
          setLastEval(msg.evaluation);
          setSnapshot((prev) => (prev ? { ...prev, standby_buffer: msg.standby_buffer } : prev));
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

  const scrollRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  // Live location from this device (macOS uses Wi-Fi positioning).
  // Falls back to the backend default (Accelerator Centre, Waterloo) if denied.
  const lastGpsSentRef = useRef<{ lat: number; lon: number; at: number } | null>(null);

  const sendPosition = useCallback((pos: GeolocationPosition, force = false) => {
    const { latitude: lat, longitude: lon, accuracy } = pos.coords;
    setGpsStatus("live");
    const prev = lastGpsSentRef.current;
    const t = Date.now();
    const movedM = prev
      ? Math.hypot((lat - prev.lat) * 111_320, (lon - prev.lon) * 111_320 * Math.cos((lat * Math.PI) / 180))
      : Infinity;
    if (!force && prev && movedM < 10 && t - prev.at < 30_000) return;
    lastGpsSentRef.current = { lat, lon, at: t };
    api
      .updateGps(lat, lon, "", Math.round(accuracy * 10) / 10)
      .then(() => refreshAll())
      .catch(() => {});
  }, [refreshAll]);

  const onGeoError = useCallback((err: GeolocationPositionError) => {
    setGpsStatus(err.code === err.PERMISSION_DENIED ? "denied" : "pending");
  }, []);

  useEffect(() => {
    if (!("geolocation" in navigator)) {
      setGpsStatus("unsupported");
      return;
    }
    const watchId = navigator.geolocation.watchPosition((p) => sendPosition(p), onGeoError, {
      enableHighAccuracy: true,
      maximumAge: 15_000,
      timeout: 20_000,
    });
    return () => navigator.geolocation.clearWatch(watchId);
  }, [sendPosition, onGeoError]);

  const requestLocation = useCallback(() => {
    if (!("geolocation" in navigator)) return;
    setGpsStatus("pending");
    navigator.geolocation.getCurrentPosition((p) => sendPosition(p, true), onGeoError, {
      enableHighAccuracy: true,
      timeout: 15_000,
    });
  }, [sendPosition, onGeoError]);

  const activeIncident = incidents.find((i) => i.id === snapshot?.active_incident_id) ?? null;
  const hw = snapshot?.hardware;
  const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  const tabs: { id: TabId; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: "home", label: "Home", icon: <Home size={19} strokeWidth={1.8} /> },
    { id: "listen", label: "Listen", icon: <Mic size={19} strokeWidth={1.8} /> },
    { id: "map", label: "Map", icon: <MapPin size={19} strokeWidth={1.8} /> },
    { id: "vault", label: "Vault", icon: <Archive size={19} strokeWidth={1.8} />, count: incidents.length },
    { id: "settings", label: "Settings", icon: <Settings size={19} strokeWidth={1.8} /> },
  ];

  const guardSection: GuardSection | null = GUARD_TABS.includes(tab) ? (tab as GuardSection) : null;

  return (
    <div className="device-stage">
      <div className="phone-frame">
        <div className="phone-screen" id="phone-screen">
          <div className="phone-statusbar" aria-hidden="true">
            <span>{timeStr}</span>
            <div className="dynamic-island" />
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <Wifi size={13} /> 5G
            </span>
          </div>

          <header className="phone-header">
            <div className="brand-row">
              <img className="brand-logo" src="/logo.svg" alt="" aria-hidden="true" />
              <h1 className="brand-title">Grabbit</h1>
            </div>

            {hw && (
              <div className="indicators" role="group" aria-label="Clip status">
                <span
                  className={`ind ${hw.ble_state === "connected" ? "live" : hw.ble_state === "error" ? "hot-soft" : "off"}`}
                  title={
                    hw.ble_state === "connected"
                      ? `Clip connected over Bluetooth`
                      : hw.ble_state === "error"
                      ? "Clip Bluetooth problem (see Settings)"
                      : "Looking for the clip…"
                  }
                  aria-label={hw.ble_state === "connected" ? "Clip connected" : "Clip not connected"}
                >
                  {hw.ble_state === "connected" ? <BluetoothConnected size={14} /> : <Bluetooth size={14} />}
                </span>
                <span className="ind" title={`LED ${hw.led_color.toLowerCase()}`} aria-label={`LED ${hw.led_color.toLowerCase()}`}>
                  <span className={`ind-led ${hw.led_color}`} />
                </span>
                <span
                  className={`ind ${hw.stealth_mode ? "off" : hw.vibrating ? "hot" : ""}`}
                  title={hw.stealth_mode ? "Vibration off (stealth)" : "Vibration ready"}
                  aria-label={hw.stealth_mode ? "Vibration off" : "Vibration ready"}
                >
                  <Vibrate size={14} />
                </span>
                <span
                  className={`ind ${capture.mic ? "live" : "off"}`}
                  title={capture.mic ? "Microphone listening" : "Microphone off"}
                  aria-label={capture.mic ? "Microphone listening" : "Microphone off"}
                >
                  <Mic size={14} />
                </span>
                <span
                  className={`ind ${capture.camera ? "hot" : "off"}`}
                  title={capture.camera ? "Camera recording" : "Camera off"}
                  aria-label={capture.camera ? "Camera recording" : "Camera off"}
                >
                  <Camera size={14} />
                </span>
                <span
                  className={`ind ${gpsStatus === "live" ? "live" : "off"}`}
                  title={gpsStatus === "live" ? "Live location" : "Default location"}
                  aria-label={gpsStatus === "live" ? "Live location" : "Default location"}
                >
                  <MapPin size={14} />
                </span>
              </div>
            )}
          </header>

          <main className="phone-scroll" ref={scrollRef}>
            {error && (
              <div className="banner" role="alert">
                <CloudOff size={18} />
                <div>
                  <strong>Can't reach Grabbit</strong>
                  {error}
                </div>
              </div>
            )}

            {/* Always mounted so listening and recording continue across tabs */}
            {snapshot && (
              <LiveGuardView
                section={guardSection}
                hardware={snapshot.hardware}
                gps={snapshot.gps}
                place={snapshot.place ?? null}
                gpsStatus={gpsStatus}
                buffer={snapshot.standby_buffer}
                config={snapshot.trigger_config}
                activeIncident={activeIncident}
                lastIncident={incidents[0] ?? null}
                lastEval={lastEval}
                onRefresh={refreshAll}
                onOpenVault={(id) => {
                  setSelectedIncidentId(id ?? null);
                  setTab("vault");
                }}
                onNavigate={(s) => setTab(s)}
                onRequestLocation={requestLocation}
                onCaptureChange={setCapture}
              />
            )}

            {tab === "vault" && (
              <div className="view">
                <EvidenceVaultView
                  incidents={incidents}
                  selectedId={selectedIncidentId}
                  onSelect={(id) => {
                    setSelectedIncidentId(id);
                    scrollRef.current?.scrollTo({ top: 0 });
                  }}
                  onRefresh={refreshAll}
                  config={snapshot?.trigger_config ?? null}
                  onExit={() => setTab("home")}
                />
              </div>
            )}

            {snapshot && tab === "settings" && (
              <div className="view">
                <CalibrationView config={snapshot.trigger_config} nearMisses={nearMisses} onRefresh={refreshAll} />
                <HardwarePanel hardware={snapshot.hardware} onRefresh={refreshAll} />
              </div>
            )}
          </main>

          <nav className="bottom-nav" aria-label="Main">
            {tabs.map((t) => (
              <button
                key={t.id}
                className={`tab-btn ${tab === t.id ? "active" : ""}`}
                aria-current={tab === t.id ? "page" : undefined}
                onClick={() => {
                  if (t.id === "vault") setSelectedIncidentId(null);
                  setTab(t.id);
                }}
              >
                <span className="tab-icon">
                  {t.icon}
                  {!!t.count && <span className="tab-count">{t.count > 99 ? "99+" : t.count}</span>}
                </span>
                {t.label}
              </button>
            ))}
          </nav>

          <div className="home-indicator-bar" aria-hidden="true">
            <div className="home-indicator" />
          </div>
        </div>
      </div>
    </div>
  );
};

export default App;
