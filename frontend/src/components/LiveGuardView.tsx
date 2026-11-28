import React, { useEffect, useRef, useState } from "react";
import {
  Camera,
  Cpu,
  EyeOff,
  MapPin,
  Mic,
  ShieldAlert,
  ShieldCheck,
  Vibrate,
} from "lucide-react";
import { api } from "../api";
import type {
  GpsPoint,
  HardwareStatus,
  IncidentRecord,
  StandbyBufferStatus,
  TriggerConfig,
  TriggerEvaluation,
} from "../types";

interface Props {
  hardware: HardwareStatus;
  gps: GpsPoint;
  buffer: StandbyBufferStatus;
  config: TriggerConfig;
  activeIncident: IncidentRecord | null;
  lastEval: TriggerEvaluation | null;
  onRefresh: () => Promise<void>;
  onOpenVault: (incidentId?: string) => void;
}

const PRESET_GPS = [
  { label: "Waterloo", lat: 43.4723, lon: -80.5449, jurisdiction: "Waterloo, Ontario, Canada" },
  { label: "Toronto", lat: 43.6532, lon: -79.3832, jurisdiction: "Toronto, Ontario, Canada" },
];

export const LiveGuardView: React.FC<Props> = ({
  hardware,
  gps,
  buffer,
  config,
  activeIncident,
  lastEval,
  onRefresh,
  onOpenVault,
}) => {
  const [esp32Input, setEsp32Input] = useState(hardware.esp32_base_url);
  const [utterance, setUtterance] = useState("");
  const [busy, setBusy] = useState(false);
  const [streamActive, setStreamActive] = useState(false);
  const [deviceStatus, setDeviceStatus] = useState("Camera & mic idle");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const standbyLoopRef = useRef<number | null>(null);
  const incidentRecorderRef = useRef<MediaRecorder | null>(null);
  const incidentChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    return () => stopBridge();
  }, []);

  const stopBridge = () => {
    if (standbyLoopRef.current) {
      window.clearInterval(standbyLoopRef.current);
      standbyLoopRef.current = null;
    }
    if (incidentRecorderRef.current && incidentRecorderRef.current.state !== "inactive") {
      incidentRecorderRef.current.stop();
    }
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStreamActive(false);
    setDeviceStatus("Camera & mic idle");
  };

  const startLiveDevices = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      mediaStreamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setStreamActive(true);
      setDeviceStatus("Mic & webcam live (6s RAM chunks)");

      const audioTrack = stream.getAudioTracks()[0];
      const videoTrack = stream.getVideoTracks()[0];
      await api.updateSensors({
        mic_connected: true,
        webcam_connected: Boolean(videoTrack),
        mic_source: audioTrack?.label || "Mic",
        webcam_source: videoTrack?.label || "Camera",
      });

      const captureAudioChunk = () => {
        if (!mediaStreamRef.current) return;
        const audioOnly = new MediaStream(mediaStreamRef.current.getAudioTracks());
        const recorder = new MediaRecorder(audioOnly);
        const chunks: Blob[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = async () => {
          if (chunks.length === 0) return;
          const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
          try {
            const res = await api.uploadStandbyAudio(blob);
            if (res.incident) startVideoEvidenceCapture(res.incident.id);
            await onRefresh();
          } catch {
            // keep listening
          }
        };
        recorder.start();
        window.setTimeout(() => {
          if (recorder.state === "recording") recorder.stop();
        }, 4500);
      };

      captureAudioChunk();
      standbyLoopRef.current = window.setInterval(captureAudioChunk, 6000);
    } catch {
      setDeviceStatus("Camera/mic blocked — use phrase test below");
    }
  };

  const startVideoEvidenceCapture = (incidentId: string) => {
    if (!mediaStreamRef.current) return;
    if (incidentRecorderRef.current && incidentRecorderRef.current.state === "recording") return;
    incidentChunksRef.current = [];
    const rec = new MediaRecorder(mediaStreamRef.current);
    incidentRecorderRef.current = rec;
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) incidentChunksRef.current.push(e.data);
    };
    rec.onstop = async () => {
      if (incidentChunksRef.current.length > 0) {
        const videoBlob = new Blob(incidentChunksRef.current, { type: rec.mimeType || "video/webm" });
        await api.uploadIncidentMedia(incidentId, "video", videoBlob);
        await onRefresh();
      }
    };
    rec.start();
    setDeviceStatus("Recording video + audio to Vault");
  };

  const handleManualTrigger = async () => {
    setBusy(true);
    try {
      const res = await api.triggerHighAlert("Manual trigger", "mobile_button");
      if (streamActive && res.incident) startVideoEvidenceCapture(res.incident.id);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleReturnStandby = async () => {
    setBusy(true);
    try {
      if (incidentRecorderRef.current && incidentRecorderRef.current.state === "recording") {
        incidentRecorderRef.current.stop();
      }
      await api.returnToStandby();
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateCue = async (textOverride?: string) => {
    const phrase = (textOverride ?? utterance).trim();
    if (!phrase) return;
    setBusy(true);
    try {
      const res = await api.simulateCue(phrase);
      if (res.incident && streamActive) startVideoEvidenceCapture(res.incident.id);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const isAlert = hardware.state === "HIGH_ALERT";
  const markerX = Math.max(12, Math.min(88, 50 + (gps.lon - -80.5449) * 180));
  const markerY = Math.max(15, Math.min(85, 50 - (gps.lat - 43.4723) * 180));

  return (
    <>
      {/* 1. Big State Card */}
      <section className={`card ${isAlert ? "card-alert" : "card-yellow"}`}>
        <h2 className="big-state">{isAlert ? "HIGH ALERT" : "STANDBY"}</h2>
        <p className="hint-text" style={{ marginBottom: 14 }}>
          {isAlert
            ? "Recording & sealing evidence to Vault."
            : `RAM buffer only (${buffer.chunk_seconds}s). Nothing saved unless triggered.`}
        </p>

        <div className="stack">
          {!isAlert ? (
            <button className="btn btn-purple" onClick={handleManualTrigger} disabled={busy}>
              <ShieldAlert size={20} /> Trigger High Alert
            </button>
          ) : (
            <>
              <button className="btn btn-alert" onClick={handleReturnStandby} disabled={busy}>
                <ShieldCheck size={20} /> Stop & Secure Evidence
              </button>
              {activeIncident && (
                <button className="btn btn-yellow" onClick={() => onOpenVault(activeIncident.id)}>
                  View Legal Packet
                </button>
              )}
            </>
          )}

          <div className="row-2">
            <button
              className="btn btn-soft"
              onClick={() => api.setStealth(!hardware.stealth_mode).then(onRefresh)}
            >
              <EyeOff size={17} /> Stealth: {hardware.stealth_mode ? "ON" : "OFF"}
            </button>
            <button className="btn btn-soft" onClick={() => api.buzzHaptic().then(onRefresh)}>
              <Vibrate size={17} /> Buzz ({hardware.haptic_pulse_count})
            </button>
          </div>
        </div>
      </section>

      {/* 2. Clear 3-Step Quick Guide */}
      <section className="card">
        <h3 className="section-title">How to Demo</h3>
        <ol className="step-list">
          <li>Tap "Start Mic & Cam" below (or use a quick phrase button).</li>
          <li>Speak a safe-word ("{config.custom_phrases[0] || "carrot pen"}") or tap Trigger.</li>
          <li>Open the Vault tab for playback, SHA-256 check, and legal steps.</li>
        </ol>
      </section>

      {/* 3. Mic, Webcam & Cue Test */}
      <section className="card card-purple">
        <h3 className="section-title">
          <Camera size={18} /> Mic & Webcam
        </h3>
        <p className="hint-text">{deviceStatus}</p>

        <video ref={videoRef} autoPlay muted playsInline className="video-box" />

        <div style={{ marginTop: 12, marginBottom: 14 }}>
          {!streamActive ? (
            <button className="btn btn-yellow" onClick={startLiveDevices}>
              <Mic size={18} /> Start Mic & Cam
            </button>
          ) : (
            <button className="btn btn-alert" onClick={stopBridge}>
              Disconnect Mic & Cam
            </button>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <input
            className="input"
            value={utterance}
            onChange={(e) => setUtterance(e.target.value)}
            placeholder="Type phrase to test trigger..."
          />
          <button
            className="btn btn-purple btn-sm"
            onClick={() => handleSimulateCue()}
            disabled={busy}
          >
            Test
          </button>
        </div>

        <div className="chip-wrap">
          <button
            type="button"
            className="chip chip-yellow"
            style={{ cursor: "pointer" }}
            onClick={() => handleSimulateCue("Stop, I said no! Let go of me.")}
          >
            "Stop, I said no!"
          </button>
          <button
            type="button"
            className="chip"
            style={{ cursor: "pointer" }}
            onClick={() => handleSimulateCue(config.custom_phrases[0] || "carrot pen")}
          >
            "{config.custom_phrases[0] || "carrot pen"}"
          </button>
          <button
            type="button"
            className="chip"
            style={{ cursor: "pointer" }}
            onClick={() => handleSimulateCue("Oh no wait, stop the song!")}
          >
            "Stop the song" (near-miss)
          </button>
        </div>

        {lastEval && (
          <div className={`cue-card ${lastEval.triggered ? "flagged" : ""}`} style={{ marginTop: 12 }}>
            <strong style={{ fontSize: "0.86rem" }}>
              {lastEval.triggered ? "TRIGGERED" : lastEval.near_miss ? "NEAR-MISS" : "STANDBY"} ·{" "}
              {Math.round(lastEval.confidence * 100)}%
            </strong>
            <div style={{ fontSize: "0.82rem", color: "var(--ink-soft)", marginTop: 4 }}>
              {lastEval.rationale}
            </div>
          </div>
        )}
      </section>

      {/* 4. ESP32 Hardware Sync */}
      <section className="card">
        <h3 className="section-title">
          <Cpu size={18} /> Claw Clip & ESP32
        </h3>
        <div className="stack" style={{ marginTop: 10 }}>
          <div className="kv-row">
            <span>Mode</span>
            <span>{hardware.esp32_connected ? "ESP32 Connected" : "Digital Twin"}</span>
          </div>
          <div className="kv-row">
            <span>RGB LED</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span className={`led-dot ${hardware.led_color}`} /> {hardware.led_color}
            </span>
          </div>
          <div className="kv-row">
            <span>RAM Buffer</span>
            <span>
              {buffer.rolling_chunks_in_ram}/{buffer.max_chunks} chunks (0 B disk)
            </span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              className="input"
              placeholder="ESP32 IP (e.g. http://192.168.1.42)"
              value={esp32Input}
              onChange={(e) => setEsp32Input(e.target.value)}
            />
            <button
              className="btn btn-soft btn-sm"
              onClick={() => api.configureEsp32(esp32Input).then(onRefresh)}
            >
              Sync
            </button>
          </div>
        </div>
      </section>

      {/* 5. GPS Location */}
      <section className="card card-yellow">
        <h3 className="section-title">
          <MapPin size={18} /> GPS Location
        </h3>
        <p className="hint-text">Used by WebRouter to pull local recording laws & SANE hospitals.</p>

        <div className="map-box" style={{ marginBottom: 10 }}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ width: "100%", height: "100%" }}>
            <circle cx={markerX} cy={markerY} r="9" fill="#ffe566" />
            <circle cx={markerX} cy={markerY} r="4" fill={isAlert ? "#e11d48" : "#8b66ff"} />
          </svg>
          <div
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              right: 0,
              background: "#faf7ff",
              padding: "8px 12px",
              fontSize: "0.78rem",
              fontWeight: 700,
              display: "flex",
              justifyContent: "space-between",
            }}
          >
            <span>{gps.jurisdiction}</span>
            <span>
              {gps.lat.toFixed(3)}, {gps.lon.toFixed(3)}
            </span>
          </div>
        </div>

        <div className="row-2">
          {PRESET_GPS.map((loc) => (
            <button
              key={loc.label}
              type="button"
              className="btn btn-soft btn-sm"
              style={{ width: "100%" }}
              onClick={() => api.updateGps(loc.lat, loc.lon, loc.jurisdiction).then(onRefresh)}
            >
              Set {loc.label}
            </button>
          ))}
        </div>
      </section>
    </>
  );
};
