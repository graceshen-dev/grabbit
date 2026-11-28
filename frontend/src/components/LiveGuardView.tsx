import React, { useCallback, useEffect, useRef, useState } from "react";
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

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      0: { transcript: string };
    };
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface TranscriptEntry {
  id: string;
  time: string;
  text: string;
  triggered: boolean;
}

const PRESET_GPS = [
  { label: "Waterloo", lat: 43.4723, lon: -80.5449, jurisdiction: "Waterloo, Ontario, Canada" },
  { label: "Toronto", lat: 43.6532, lon: -79.3832, jurisdiction: "Toronto, Ontario, Canada" },
];

const BAR_WEIGHTS = [0.5, 0.72, 0.9, 1.0, 0.85, 1.0, 0.76, 0.95, 1.0, 0.82, 0.94, 0.7, 0.88, 0.96, 0.68, 0.52];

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

  // Device bridge state
  const [armed, setArmed] = useState(false);
  const [previewCam, setPreviewCam] = useState(false);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [selectedCamId, setSelectedCamId] = useState("");
  const [deviceStatus, setDeviceStatus] = useState("Tap Start Mic & Cam to enable USB-C Mic + Logitech Cam");
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);

  // Live microphone audio level sensor (16 bars)
  const [micLevel, setMicLevel] = useState(0);
  const [micBars, setMicBars] = useState<number[]>(Array(16).fill(4));

  // Live transcription feed
  const [interimText, setInterimText] = useState("");
  const [transcriptFeed, setTranscriptFeed] = useState<TranscriptEntry[]>([]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const alertStreamRef = useRef<MediaStream | null>(null);
  const standbyLoopRef = useRef<number | null>(null);
  const incidentRecorderRef = useRef<MediaRecorder | null>(null);
  const incidentChunksRef = useRef<Blob[]>([]);
  const activeIncidentIdRef = useRef<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const armedRef = useRef(false);
  const latestTranscriptRef = useRef("");
  const lastTriggerCheckMsRef = useRef(0);

  useEffect(() => {
    armedRef.current = armed;
  }, [armed]);

  const loadDevices = useCallback(async () => {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const mics = list.filter((d) => d.kind === "audioinput");
      const cams = list.filter((d) => d.kind === "videoinput");
      setAudioDevices(mics);
      setVideoDevices(cams);

      if (!selectedMicId && mics.length > 0) {
        const preferredMic =
          mics.find((m) => /usb|wireless|influencer|rode|dji|hollyland|boya/i.test(m.label)) ?? mics[0];
        setSelectedMicId(preferredMic.deviceId);
      }
      if (!selectedCamId && cams.length > 0) {
        const preferredCam =
          cams.find((c) => /logitech|c920|c922|c270|brio|usb/i.test(c.label)) ?? cams[0];
        setSelectedCamId(preferredCam.deviceId);
      }
    } catch {
      // Browser permissions not granted yet
    }
  }, [selectedMicId, selectedCamId]);

  useEffect(() => {
    loadDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", loadDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", loadDevices);
    };
  }, [loadDevices]);

  // Bind active camera MediaStream reliably to <video> whenever it changes
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (cameraStream) {
      el.srcObject = cameraStream;
      el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [cameraStream, hardware.state, previewCam]);

  const stopMicMeter = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setMicLevel(0);
    setMicBars(Array(16).fill(4));
  }, []);

  const startMicMeter = useCallback(
    (stream: MediaStream) => {
      stopMicMeter();
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length;
        const normalized = Math.min(100, Math.round((avg / 110) * 100));
        setMicLevel(normalized);

        const bars = BAR_WEIGHTS.map((w, idx) => {
          const bin = data[(idx * 2) % data.length] || 0;
          const pct = Math.max(8, Math.min(100, Math.round(((bin * w) / 160) * 100)));
          return pct;
        });
        setMicBars(bars);
        rafRef.current = requestAnimationFrame(tick);
      };

      tick();
    },
    [stopMicMeter]
  );

  const stopSpeechTranscription = useCallback(() => {
    if (recognitionRef.current) {
      recognitionRef.current.onend = null;
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    setInterimText("");
  }, []);

  const evaluateLiveTranscript = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      const now = Date.now();
      if (now - lastTriggerCheckMsRef.current < 1200) return;
      lastTriggerCheckMsRef.current = now;

      latestTranscriptRef.current = clean;
      try {
        const res = await api.simulateCue(clean);
        setTranscriptFeed((prev) => [
          ...prev.slice(-14),
          {
            id: `${now}`,
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
            text: clean,
            triggered: res.evaluation.triggered,
          },
        ]);
        await onRefresh();
      } catch {
        // ignore network hiccup
      }
    },
    [onRefresh]
  );

  const startSpeechTranscription = useCallback(() => {
    stopSpeechTranscription();
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;

    if (!SpeechRec) return;

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const chunk = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          setInterimText("");
          evaluateLiveTranscript(chunk);
        } else {
          interim += chunk;
        }
      }
      if (interim) {
        setInterimText(interim.trim());
        // Instant safe-word check during interim speech too
        const lower = interim.toLowerCase();
        const instantHit = config.custom_phrases.some((p) => p.trim() && lower.includes(p.toLowerCase()));
        if (instantHit) {
          evaluateLiveTranscript(interim);
        }
      }
    };

    rec.onerror = () => {
      // Keep running silently; rolling audio chunk uploads continue regardless
    };

    rec.onend = () => {
      if (armedRef.current) {
        try {
          rec.start();
        } catch {
          // ignore restart collision
        }
      }
    };

    try {
      rec.start();
      recognitionRef.current = rec;
    } catch {
      // ignore
    }
  }, [config.custom_phrases, evaluateLiveTranscript, stopSpeechTranscription]);

  const stopCameraAndRecorder = useCallback(() => {
    if (incidentRecorderRef.current && incidentRecorderRef.current.state !== "inactive") {
      incidentRecorderRef.current.stop();
    }
    alertStreamRef.current?.getTracks().forEach((t) => t.stop());
    alertStreamRef.current = null;
    setCameraStream(null);
    setPreviewCam(false);
  }, []);

  const disarmDevices = useCallback(() => {
    armedRef.current = false;
    setArmed(false);
    if (standbyLoopRef.current) {
      window.clearInterval(standbyLoopRef.current);
      standbyLoopRef.current = null;
    }
    stopSpeechTranscription();
    stopMicMeter();
    stopCameraAndRecorder();
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    setDeviceStatus("Devices disarmed");
  }, [stopCameraAndRecorder, stopMicMeter, stopSpeechTranscription]);

  useEffect(() => {
    return () => disarmDevices();
  }, [disarmDevices]);

  const startStandbyMicLoop = useCallback(
    async (micDeviceId?: string) => {
      if (standbyLoopRef.current) {
        window.clearInterval(standbyLoopRef.current);
        standbyLoopRef.current = null;
      }
      micStreamRef.current?.getTracks().forEach((t) => t.stop());

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: micDeviceId ? { deviceId: { exact: micDeviceId } } : true,
        video: false,
      });
      micStreamRef.current = stream;
      startMicMeter(stream);

      const micLabel = stream.getAudioTracks()[0]?.label || "Influencer USB-C Mic";
      await api.updateSensors({
        mic_connected: true,
        mic_source: micLabel,
      });

      const captureAudioChunk = () => {
        if (!micStreamRef.current) return;
        const recorder = new MediaRecorder(micStreamRef.current);
        const chunks: Blob[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = async () => {
          if (chunks.length === 0) return;
          const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
          try {
            const hint = latestTranscriptRef.current;
            latestTranscriptRef.current = "";
            const res = await api.uploadStandbyAudio(blob, hint);
            if (res.evaluation.transcript_snippet && !res.evaluation.transcript_snippet.startsWith("[")) {
              setTranscriptFeed((prev) => [
                ...prev.slice(-14),
                {
                  id: `${Date.now()}`,
                  time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
                  text: res.evaluation.transcript_snippet,
                  triggered: res.evaluation.triggered,
                },
              ]);
            }
            await onRefresh();
          } catch {
            // keep rolling
          }
        };
        recorder.start();
        window.setTimeout(() => {
          if (recorder.state === "recording") recorder.stop();
        }, 4500);
      };

      captureAudioChunk();
      standbyLoopRef.current = window.setInterval(captureAudioChunk, 6000);
    },
    [onRefresh, startMicMeter]
  );

  const armDevices = async () => {
    try {
      const micProbe = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      micProbe.getTracks().forEach((t) => t.stop());

      try {
        const camProbe = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        camProbe.getTracks().forEach((t) => t.stop());
      } catch {
        // Camera probe optional if only mic is plugged in
      }

      await loadDevices();
      armedRef.current = true;
      setArmed(true);

      await startStandbyMicLoop(selectedMicId || undefined);
      startSpeechTranscription();

      if (hardware.state === "HIGH_ALERT") {
        setDeviceStatus("HIGH ALERT: Logitech Cam + Mic ON");
      } else {
        setDeviceStatus("Standby: USB-C Mic ON (listening) · Camera OFF");
      }
    } catch {
      setDeviceStatus("Mic permission blocked — allow microphone in browser");
    }
  };

  const toggleCamPreview = async () => {
    if (previewCam) {
      if (hardware.state !== "HIGH_ALERT") {
        alertStreamRef.current?.getTracks().forEach((t) => t.stop());
        alertStreamRef.current = null;
        setCameraStream(null);
      }
      setPreviewCam(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: selectedCamId ? { deviceId: { exact: selectedCamId } } : true,
      });
      alertStreamRef.current = stream;
      setCameraStream(stream);
      setPreviewCam(true);
      await loadDevices();
    } catch {
      setDeviceStatus("Logitech camera permission blocked or busy");
    }
  };

  // Switch Logitech USB Camera + Influencer Mic ON automatically on HIGH_ALERT, OFF on STANDBY
  useEffect(() => {
    if (!armed) return;

    if (hardware.state === "HIGH_ALERT") {
      const incidentId = activeIncident?.id ?? null;
      activeIncidentIdRef.current = incidentId;

      const openHighAlertAv = async () => {
        if (alertStreamRef.current && incidentRecorderRef.current?.state === "recording") return;
        try {
          alertStreamRef.current?.getTracks().forEach((t) => t.stop());
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
            video: selectedCamId ? { deviceId: { exact: selectedCamId } } : true,
          });
          alertStreamRef.current = stream;
          setCameraStream(stream);

          const audioLabel = stream.getAudioTracks()[0]?.label || "Influencer USB-C Mic";
          const videoLabel = stream.getVideoTracks()[0]?.label || "Logitech USB Camera";
          await api.updateSensors({
            mic_connected: true,
            webcam_connected: true,
            mic_source: audioLabel,
            webcam_source: videoLabel,
          });

          if (incidentId) {
            incidentChunksRef.current = [];
            const rec = new MediaRecorder(stream);
            incidentRecorderRef.current = rec;
            rec.ondataavailable = (e) => {
              if (e.data.size > 0) incidentChunksRef.current.push(e.data);
            };
            rec.onstop = async () => {
              const targetId = activeIncidentIdRef.current;
              if (targetId && incidentChunksRef.current.length > 0) {
                const videoBlob = new Blob(incidentChunksRef.current, {
                  type: rec.mimeType || "video/webm",
                });
                await api.uploadIncidentMedia(targetId, "video", videoBlob);
                await onRefresh();
              }
            };
            rec.start();
          }
          setDeviceStatus("HIGH ALERT: Logitech Cam + Mic ON · Recording");
        } catch {
          setDeviceStatus("HIGH ALERT active (camera busy or blocked)");
        }
      };

      openHighAlertAv();
    } else {
      if (alertStreamRef.current && !previewCam) {
        stopCameraAndRecorder();
      }
      if (!micStreamRef.current) {
        startStandbyMicLoop(selectedMicId || undefined).catch(() => {});
      }
      setDeviceStatus("Standby: USB-C Mic ON (listening) · Camera OFF");
    }
  }, [
    armed,
    hardware.state,
    activeIncident?.id,
    selectedMicId,
    selectedCamId,
    previewCam,
    stopCameraAndRecorder,
    startStandbyMicLoop,
    onRefresh,
  ]);

  const handleManualTrigger = async () => {
    setBusy(true);
    try {
      await api.triggerHighAlert("Manual trigger", "mobile_button");
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleReturnStandby = async () => {
    setBusy(true);
    try {
      stopCameraAndRecorder();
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
      await evaluateLiveTranscript(phrase);
    } finally {
      setBusy(false);
    }
  };

  const isAlert = hardware.state === "HIGH_ALERT";
  const showVideo = isAlert || previewCam;
  const markerX = Math.max(12, Math.min(88, 50 + (gps.lon - -80.5449) * 180));
  const markerY = Math.max(15, Math.min(85, 50 - (gps.lat - 43.4723) * 180));

  return (
    <>
      {/* 1. Primary Mode & Hardware Rules Card */}
      <section className={`card ${isAlert ? "card-alert" : "card-yellow"}`}>
        <h2 className="big-state">{isAlert ? "HIGH ALERT" : "STANDBY"}</h2>
        <p className="hint-text" style={{ marginBottom: 12 }}>
          {hardware.stealth_mode
            ? "Stealth ON: no LED glow, no vibration."
            : isAlert
            ? "Red LED · Vibrating · Camera + Mic ON · Messages sent."
            : `Green LED · Mic ON listening (${buffer.chunk_seconds}s RAM) · Camera OFF.`}
        </p>

        <div className="stack">
          {!isAlert ? (
            <button className="btn btn-purple" onClick={handleManualTrigger} disabled={busy}>
              <ShieldAlert size={19} /> Trigger High Alert
            </button>
          ) : (
            <>
              <button className="btn btn-alert" onClick={handleReturnStandby} disabled={busy}>
                <ShieldCheck size={19} /> Return to Standby
              </button>
              {activeIncident && (
                <button className="btn btn-yellow" onClick={() => onOpenVault(activeIncident.id)}>
                  View Messages & Legal Packet
                </button>
              )}
            </>
          )}

          <div className="row-2">
            <button
              className="btn btn-soft"
              onClick={() => api.setStealth(!hardware.stealth_mode).then(onRefresh)}
            >
              <EyeOff size={16} /> Stealth: {hardware.stealth_mode ? "ON" : "OFF"}
            </button>
            <button
              className="btn btn-soft"
              disabled={hardware.stealth_mode}
              onClick={() => api.buzzHaptic().then(onRefresh)}
            >
              <Vibrate size={16} /> {hardware.stealth_mode ? "Muted" : hardware.vibrating ? "Vibrating" : "Buzz"}
            </button>
          </div>
        </div>
      </section>

      {/* 2. Live Logitech USB Cam + Influencer USB-C Mic + Mic Sensor + Live Transcript */}
      <section className="card card-purple">
        <h3 className="section-title">
          <Camera size={18} /> Logitech Cam & USB-C Mic
        </h3>
        <p className="hint-text" style={{ marginBottom: 10 }}>{deviceStatus}</p>

        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="video-box"
          style={{ display: showVideo ? "block" : "none" }}
        />

        {!showVideo && (
          <div
            className="kv-row"
            style={{ background: "#1e162e", color: "#fff3b8", padding: "20px 14px", justifyContent: "center" }}
          >
            Camera OFF in Standby · Turns ON on High Alert
          </div>
        )}

        {/* Live Microphone Activity Sensor */}
        <div className="mic-meter-box" style={{ marginTop: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem", fontWeight: 800, marginBottom: 8 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Mic size={14} /> Mic Sensor
            </span>
            <span>{armed ? (micLevel > 14 ? `LIVE · ${micLevel}%` : `Quiet · ${micLevel}%`) : "Off"}</span>
          </div>
          <div className="mic-bars" aria-label="Live microphone input level">
            {micBars.map((pct, i) => (
              <div
                key={i}
                className={`mic-bar ${pct > 62 ? "hot" : ""}`}
                style={{ height: `${armed ? pct : 6}%` }}
              />
            ))}
          </div>
        </div>

        {/* Live Speech Transcription Feed */}
        <div className="transcript-box" style={{ marginTop: 8 }}>
          <div style={{ fontSize: "0.76rem", fontWeight: 800, marginBottom: 6 }}>
            Live Trigger Transcript
          </div>
          {transcriptFeed.length === 0 && !interimText ? (
            <div style={{ color: "var(--ink-soft)" }}>
              {armed ? "Listening... speak to see words here." : "Arm Mic below to transcribe live speech."}
            </div>
          ) : (
            <>
              {transcriptFeed.map((entry) => (
                <div key={entry.id} className="transcript-line">
                  <strong>[{entry.time}]</strong> {entry.text}{" "}
                  {entry.triggered && <span className="chip chip-yellow" style={{ padding: "2px 6px" }}>TRIGGER</span>}
                </div>
              ))}
              {interimText && <div className="transcript-interim">{interimText}...</div>}
            </>
          )}
        </div>

        <div className="stack" style={{ marginTop: 10 }}>
          {audioDevices.length > 0 && (
            <select
              className="select"
              value={selectedMicId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedMicId(nextId);
                if (armed) startStandbyMicLoop(nextId).catch(() => {});
              }}
            >
              {audioDevices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  Mic: {d.label || `Audio Input ${i + 1}`}
                </option>
              ))}
            </select>
          )}

          {videoDevices.length > 0 && (
            <select
              className="select"
              value={selectedCamId}
              onChange={(e) => setSelectedCamId(e.target.value)}
            >
              {videoDevices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  Cam: {d.label || `Video Input ${i + 1}`}
                </option>
              ))}
            </select>
          )}

          <div className="row-2">
            {!armed ? (
              <button className="btn btn-yellow" onClick={armDevices}>
                <Mic size={17} /> Start Mic & Cam
              </button>
            ) : (
              <button className="btn btn-soft" onClick={disarmDevices}>
                Stop Mic & Cam
              </button>
            )}
            <button className="btn btn-soft" onClick={toggleCamPreview}>
              <Camera size={17} /> {previewCam ? "Hide Cam" : "Test Cam"}
            </button>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 12, marginBottom: 8 }}>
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
          <div className={`cue-card ${lastEval.triggered ? "flagged" : ""}`} style={{ marginTop: 10 }}>
            <strong style={{ fontSize: "0.84rem" }}>
              {lastEval.triggered ? "TRIGGERED" : lastEval.near_miss ? "NEAR-MISS" : "STANDBY"} ·{" "}
              {Math.round(lastEval.confidence * 100)}%
            </strong>
            <div style={{ fontSize: "0.8rem", color: "var(--ink-soft)", marginTop: 4 }}>
              {lastEval.rationale}
            </div>
          </div>
        )}
      </section>

      {/* 3. ESP32 Hardware State & Trigger Test */}
      <section className="card">
        <h3 className="section-title">
          <Cpu size={18} /> ESP32 Sync
        </h3>
        <div className="stack" style={{ marginTop: 8 }}>
          <div className="kv-row">
            <span>LED Glow</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span className={`led-dot ${hardware.led_color}`} /> {hardware.led_color}
            </span>
          </div>
          <div className="kv-row">
            <span>Vibration</span>
            <span>
              {hardware.stealth_mode
                ? "OFF (Stealth)"
                : hardware.vibrating
                ? "Vibrating"
                : "Idle"}
            </span>
          </div>
          <div className="kv-row">
            <span>Mic / Camera</span>
            <span>
              Mic {hardware.mic_on ? "ON" : "OFF"} · Cam {hardware.camera_on ? "ON" : "OFF"}
            </span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
            <button
              className="btn btn-soft btn-sm"
              style={{ width: "100%" }}
              onClick={() => api.sendEsp32Mode("stealth", !hardware.stealth_mode).then(onRefresh)}
            >
              ESP Stealth
            </button>
            <button
              className="btn btn-soft btn-sm"
              style={{ width: "100%" }}
              onClick={() => api.sendEsp32Mode("standby").then(onRefresh)}
            >
              ESP Standby
            </button>
            <button
              className="btn btn-yellow btn-sm"
              style={{ width: "100%" }}
              onClick={() => api.sendEsp32Mode("high-alert").then(onRefresh)}
            >
              ESP Alert
            </button>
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

      {/* 4. GPS Location */}
      <section className="card card-yellow">
        <h3 className="section-title">
          <MapPin size={18} /> GPS Location
        </h3>
        <div className="map-box" style={{ marginBottom: 10 }}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ width: "100%", height: "100%" }}>
            <circle cx={markerX} cy={markerY} r="9" fill="#ffe359" />
            <circle cx={markerX} cy={markerY} r="4" fill={isAlert ? "#e11d48" : "#7d55ff"} />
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
