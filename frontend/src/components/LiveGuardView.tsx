import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Archive,
  Camera,
  CameraOff,
  ChevronDown,
  ChevronRight,
  Crosshair,
  EyeOff,
  Lock,
  MapPin,
  Mic,
  MicOff,
  Minimize2,
  RefreshCw,
  RotateCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import { api } from "../api";
import { listenForAlertSounds } from "../edgeImpulse";
import { LocationMap } from "./LocationMap";
import { ResourceList } from "./ResourceList";
import { RotatedVideo } from "./RotatedVideo";
import type {
  GpsPoint,
  HardwareStatus,
  IncidentRecord,
  LegalPacket,
  PlaceInfo,
  StandbyBufferStatus,
  TriggerConfig,
  TriggerEvaluation,
} from "../types";

export type GuardSection = "home" | "listen" | "map";
export type GpsStatus = "live" | "pending" | "denied" | "unsupported";

interface Props {
  section: GuardSection | null;
  hardware: HardwareStatus;
  gps: GpsPoint;
  place: PlaceInfo | null;
  gpsStatus: GpsStatus;
  buffer: StandbyBufferStatus;
  config: TriggerConfig;
  activeIncident: IncidentRecord | null;
  lastIncident: IncidentRecord | null;
  lastEval: TriggerEvaluation | null;
  onRefresh: () => Promise<void>;
  onOpenVault: (incidentId?: string) => void;
  onNavigate: (section: GuardSection) => void;
  onRequestLocation: () => void;
  onCaptureChange?: (state: { mic: boolean; camera: boolean }) => void;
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
  { label: "Accelerator Centre", lat: 43.4775, lon: -80.5489, jurisdiction: "Waterloo, Ontario, Canada" },
  { label: "Toronto", lat: 43.6532, lon: -79.3832, jurisdiction: "Toronto, Ontario, Canada" },
];

// Mirrors the backend's always-trigger phrases so we can act on words *while*
// they're being spoken, instead of waiting for the recogniser's end-of-sentence pause.
const INSTANT_DISTRESS = new RegExp(
  [
    "\\b(help|stop|no)\\b[\\s,!.]+\\1\\b",
    "\\bhelp me\\b",
    "\\b(some|any)(one|body) help\\b",
    "\\bstop (it|that|touching me)\\b",
    "\\bplease stop\\b",
    "\\bi said no\\b",
    "\\bno means no\\b",
    "\\blet (me )?go\\b",
    "\\bget (off|away from) me\\b",
    "\\bget your hands off\\b",
    "\\bdon'?t touch me\\b",
    "\\bleave me alone\\b",
    "\\bback off\\b",
    "\\byou'?re hurting me\\b",
    "\\bi don'?t (want|consent)\\b",
    "\\bcall (the )?(police|911|cops)\\b",
    "\\bi (don'?t|do not) feel safe\\b",
    "\\b(keeps?|stop|quit) grabbing\\b",
    "\\bgrabbing (me\\b|my (arm|wrist|hand|hair|neck|leg|waist|shoulder|body|chest|butt))",
    "\\bwhere are you taking me\\b",
    "\\bi'?m scared\\b",
  ].join("|"),
  "i"
);

const BAR_WEIGHTS = [0.5, 0.72, 0.9, 1.0, 0.85, 1.0, 0.76, 0.95, 1.0, 0.82, 0.94, 0.7, 0.88, 0.96, 0.68, 0.52];

const fmtElapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export const LiveGuardView: React.FC<Props> = ({
  section,
  hardware,
  gps,
  place,
  gpsStatus,
  buffer,
  config,
  activeIncident,
  lastIncident,
  lastEval,
  onRefresh,
  onOpenVault,
  onNavigate,
  onRequestLocation,
  onCaptureChange,
}) => {
  const [busy, setBusy] = useState(false);

  // Device bridge state
  const [armed, setArmed] = useState(false);
  const [previewCam, setPreviewCam] = useState(false);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [selectedCamId, setSelectedCamId] = useState("");
  const [deviceStatus, setDeviceStatus] = useState("");
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);

  // Live microphone audio level sensor (16 bars)
  const [micLevel, setMicLevel] = useState(0);
  const [micBars, setMicBars] = useState<number[]>(Array(16).fill(4));

  // Live transcription feed
  const [interimText, setInterimText] = useState("");
  const [transcriptFeed, setTranscriptFeed] = useState<TranscriptEntry[]>([]);

  // Nearby support (Nimble WebRouter), fetched when the Map tab opens
  const [nearby, setNearby] = useState<LegalPacket | null>(null);
  const [nearbyLoading, setNearbyLoading] = useState(false);
  const [nearbyError, setNearbyError] = useState(false);
  const nearbyKeyRef = useRef("");

  // Full-screen alert mode
  const [alertMinimized, setAlertMinimized] = useState(false);
  const [alertStartedAt, setAlertStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayVideoRef = useRef<HTMLVideoElement | null>(null);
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
  const [standbyMic, setStandbyMic] = useState<MediaStream | null>(null);
  const latestTranscriptRef = useRef("");
  const instantFiredRef = useRef(false);
  const lastTriggerCheckMsRef = useRef(0);

  useEffect(() => {
    armedRef.current = armed;
  }, [armed]);

  // Tell the header what's actually live on this device.
  useEffect(() => {
    onCaptureChange?.({ mic: armed || hardware.state === "HIGH_ALERT", camera: !!cameraStream });
  }, [armed, cameraStream, hardware.state, onCaptureChange]);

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

  // Bind the active camera stream to both <video> elements (Listen tab + alert screen)
  useEffect(() => {
    for (const el of [videoRef.current, overlayVideoRef.current]) {
      if (!el) continue;
      if (cameraStream) {
        if (el.srcObject !== cameraStream) el.srcObject = cameraStream;
        el.play().catch(() => {});
      } else {
        el.srcObject = null;
      }
    }
  }, [cameraStream, hardware.state, previewCam, alertMinimized, section]);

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
        setMicLevel(Math.min(100, Math.round((avg / 110) * 100)));
        setMicBars(
          BAR_WEIGHTS.map((w, idx) => {
            const bin = data[(idx * 2) % data.length] || 0;
            return Math.max(8, Math.min(100, Math.round(((bin * w) / 160) * 100)));
          })
        );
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

  // `show`: add a line to the "Heard" feed. Instant (mid-sentence) checks don't,
  // so one utterance appears once, as its final wording.
  const evaluateLiveTranscript = useCallback(
    async (text: string, { urgent = false, show = true } = {}) => {
      const clean = text.trim();
      if (!clean) return;
      const ts = Date.now();
      const id = `${ts}-${Math.random().toString(36).slice(2, 6)}`;
      latestTranscriptRef.current = clean;
      if (show) {
        // Show what was heard right away; the trigger badge fills in when the check returns.
        setTranscriptFeed((prev) => [
          ...prev.slice(-24),
          {
            id,
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
            text: clean,
            triggered: INSTANT_DISTRESS.test(clean.toLowerCase()),
          },
        ]);
      }
      if (!urgent && ts - lastTriggerCheckMsRef.current < 1200) return;
      lastTriggerCheckMsRef.current = ts;
      try {
        const res = await api.simulateCue(clean);
        if (show) {
          setTranscriptFeed((prev) =>
            prev.map((t) => (t.id === id ? { ...t, triggered: t.triggered || res.evaluation.triggered } : t))
          );
        }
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
          const alreadyFired = instantFiredRef.current;
          instantFiredRef.current = false;
          evaluateLiveTranscript(chunk, { urgent: alreadyFired });
        } else {
          interim += chunk;
        }
      }
      if (interim) {
        setInterimText(interim.trim());
        const lower = interim.toLowerCase();
        const instantHit =
          INSTANT_DISTRESS.test(lower) || config.custom_phrases.some((p) => p.trim() && lower.includes(p.toLowerCase()));
        // Fire once per utterance as soon as the phrase appears mid-sentence.
        if (instantHit && !instantFiredRef.current) {
          instantFiredRef.current = true;
          evaluateLiveTranscript(interim, { urgent: true, show: false });
        }
      }
    };

    rec.onerror = () => {};
    rec.onend = () => {
      // Chrome stops recognition every so often; restart after a short pause so
      // back-to-back restarts don't collide and drop words.
      if (!armedRef.current) return;
      window.setTimeout(() => {
        if (!armedRef.current || recognitionRef.current !== rec) return;
        try {
          rec.start();
        } catch {
          // ignore restart collision
        }
      }, 150);
    };

    try {
      rec.start();
      recognitionRef.current = rec;
    } catch {
      // ignore
    }
  }, [config.custom_phrases, evaluateLiveTranscript, stopSpeechTranscription]);

  // ---- Evidence capture (High Alert) ------------------------------------
  const evidenceRef = useRef<{
    active: boolean;
    video: MediaRecorder | null;
    audio: MediaRecorder | null;
    videoChunks: Blob[];
    audioChunks: Blob[];
    stopped: Promise<void>[];
  }>({ active: false, video: null, audio: null, videoChunks: [], audioChunks: [], stopped: [] });
  const openingRef = useRef(false);
  const flushTimerRef = useRef<number | null>(null);
  const uploadChainRef = useRef<Promise<void>>(Promise.resolve());
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const resolveIncidentId = async (): Promise<string | null> => {
    if (activeIncidentIdRef.current) return activeIncidentIdRef.current;
    try {
      const st = await api.getState();
      if (st.active_incident_id) return (activeIncidentIdRef.current = st.active_incident_id);
      const list = await api.listIncidents();
      return (activeIncidentIdRef.current = list[0]?.id ?? null);
    } catch {
      return null;
    }
  };

  // Uploads run one at a time so a slower partial upload can never overwrite the final file.
  const queueEvidenceUpload = (final: boolean) => {
    const ev = evidenceRef.current;
    const videoChunks = [...ev.videoChunks];
    const audioChunks = [...ev.audioChunks];
    const videoType = ev.video?.mimeType || "video/webm";
    const audioType = ev.audio?.mimeType || "audio/webm";
    uploadChainRef.current = uploadChainRef.current.then(async () => {
      if (!videoChunks.length && !audioChunks.length) return;
      const id = await resolveIncidentId();
      if (!id) return;
      try {
        if (videoChunks.length) await api.uploadIncidentMedia(id, "video", new Blob(videoChunks, { type: videoType }));
        if (audioChunks.length) await api.uploadIncidentMedia(id, "audio", new Blob(audioChunks, { type: audioType }));
      } catch {
        // next flush retries with everything recorded so far
      }
      if (final) {
        activeIncidentIdRef.current = null;
        await onRefreshRef.current();
      }
    });
    return uploadChainRef.current;
  };

  const finishEvidence = () => {
    const ev = evidenceRef.current;
    if (!ev.active) return;
    ev.active = false;
    if (flushTimerRef.current) {
      window.clearInterval(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    for (const r of [ev.video, ev.audio]) {
      if (r && r.state !== "inactive") {
        try {
          r.requestData();
        } catch {
          // ignore
        }
        r.stop();
      }
    }
    Promise.all(ev.stopped).then(() => queueEvidenceUpload(true));
  };
  const finishEvidenceRef = useRef(finishEvidence);
  finishEvidenceRef.current = finishEvidence;

  const stopCameraAndRecorder = useCallback(() => {
    finishEvidenceRef.current();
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
    setStandbyMic(null);
    setDeviceStatus("");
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
      setStandbyMic(null);

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: micDeviceId ? { deviceId: { exact: micDeviceId } } : true,
        video: false,
      });
      micStreamRef.current = stream;
      startMicMeter(stream);
      setStandbyMic(stream);

      const micLabel = stream.getAudioTracks()[0]?.label || "Influencer USB-C Mic";
      await api.updateSensors({ mic_connected: true, mic_source: micLabel });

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
            if (
              !recognitionRef.current &&
              res.evaluation.transcript_snippet &&
              !res.evaluation.transcript_snippet.startsWith("[") &&
              res.evaluation.transcript_snippet !== hint
            ) {
              setTranscriptFeed((prev) => [
                ...prev.slice(-24),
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

  const armDevices = useCallback(async () => {
    try {
      const micProbe = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      micProbe.getTracks().forEach((t) => t.stop());
      try {
        const camProbe = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        camProbe.getTracks().forEach((t) => t.stop());
      } catch {
        // Camera optional
      }
      await loadDevices();
      armedRef.current = true;
      setArmed(true);
      await startStandbyMicLoop(selectedMicId || undefined);
      startSpeechTranscription();
      setDeviceStatus("");
    } catch {
      setDeviceStatus("Microphone access is blocked. Allow it in your browser to listen.");
    }
  }, [loadDevices, selectedMicId, startSpeechTranscription, startStandbyMicLoop]);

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
      setDeviceStatus("Camera is blocked or in use by another app.");
    }
  };

  const isAlert = hardware.state === "HIGH_ALERT";

  useEffect(() => {
    if (!armed || !standbyMic || isAlert) return;

    const showSoundError = (error: unknown) => {
      console.error("Edge Impulse sound detection", error);
      setDeviceStatus("Sound detection could not start or send an alert.");
    };

    try {
      return listenForAlertSounds(standbyMic, async ({ label, confidence }) => {
        if (!armedRef.current || micStreamRef.current !== standbyMic) return;
        await api.triggerHighAlert(label, "edge_impulse", confidence);
        await onRefresh();
      }, showSoundError);
    } catch (error) {
      showSoundError(error);
    }
  }, [armed, standbyMic, isAlert, onRefresh]);

  // Keep the newest known incident id for the video upload (the incident may
  // arrive a moment after the hardware flips to High Alert).
  useEffect(() => {
    if (activeIncident?.id) activeIncidentIdRef.current = activeIncident.id;
  }, [activeIncident?.id]);

  // High Alert: camera + mic always turn on and record, even if the user never
  // tapped Listen. Standby: camera off; mic keeps listening only if armed.
  useEffect(() => {
    if (isAlert) {
      if (!armedRef.current) {
        armDevices();
      }
      const openHighAlertAv = async () => {
        if (openingRef.current || evidenceRef.current.active) return;
        openingRef.current = true;
        try {
          alertStreamRef.current?.getTracks().forEach((t) => t.stop());
          const audioC: MediaTrackConstraints | boolean = selectedMicId ? { deviceId: { ideal: selectedMicId } } : true;
          const videoC: MediaTrackConstraints | boolean = selectedCamId ? { deviceId: { ideal: selectedCamId } } : true;
          let stream: MediaStream;
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: audioC, video: videoC });
          } catch {
            // Camera blocked/busy: still capture full audio.
            stream = await navigator.mediaDevices.getUserMedia({ audio: audioC, video: false });
            setDeviceStatus("Camera is blocked or busy, so only audio and location are being saved.");
          }
          alertStreamRef.current = stream;
          const hasVideo = stream.getVideoTracks().length > 0;
          setCameraStream(hasVideo ? stream : null);
          if (hasVideo) setDeviceStatus("");

          api
            .updateSensors({
              mic_connected: true,
              webcam_connected: hasVideo,
              mic_source: stream.getAudioTracks()[0]?.label || "Influencer USB-C Mic",
              webcam_source: stream.getVideoTracks()[0]?.label || "Logitech USB Camera",
            })
            .catch(() => {});

          const ev = evidenceRef.current;
          ev.active = true;
          ev.videoChunks = [];
          ev.audioChunks = [];
          ev.stopped = [];

          const makeRecorder = (src: MediaStream, sink: Blob[], preferred: string[]) => {
            const mimeType = preferred.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported?.(m));
            const rec = mimeType ? new MediaRecorder(src, { mimeType }) : new MediaRecorder(src);
            rec.ondataavailable = (e) => {
              if (e.data.size > 0) sink.push(e.data);
            };
            ev.stopped.push(new Promise<void>((resolve) => (rec.onstop = () => resolve())));
            rec.start(1000);
            return rec;
          };

          ev.video = hasVideo ? makeRecorder(stream, ev.videoChunks, ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]) : null;
          ev.audio = makeRecorder(new MediaStream(stream.getAudioTracks()), ev.audioChunks, ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]);
          incidentRecorderRef.current = ev.video ?? ev.audio;

          // Save progress continuously so the Vault has media even mid-alert.
          if (flushTimerRef.current) window.clearInterval(flushTimerRef.current);
          flushTimerRef.current = window.setInterval(() => {
            queueEvidenceUpload(false);
          }, 8000);
        } catch {
          setDeviceStatus("Microphone and camera are blocked. Only location is being saved.");
        } finally {
          openingRef.current = false;
        }
      };
      openHighAlertAv();
    } else {
      if (evidenceRef.current.active || (alertStreamRef.current && !previewCam)) {
        stopCameraAndRecorder();
      }
      setDeviceStatus("");
      if (armed && !micStreamRef.current) {
        startStandbyMicLoop(selectedMicId || undefined).catch(() => {});
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAlert, armed, selectedMicId, selectedCamId]);

  // Alert timer + reset minimise state each time a new alert starts
  useEffect(() => {
    if (isAlert) {
      const started = activeIncident?.created_at ? new Date(activeIncident.created_at).getTime() : Date.now();
      setAlertStartedAt((prev) => prev ?? started);
      return;
    }
    setAlertStartedAt(null);
    setAlertMinimized(false);
  }, [isAlert, activeIncident?.created_at]);

  useEffect(() => {
    if (!isAlert) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [isAlert]);

  // Stealth full-screen clock
  useEffect(() => {
    if (!hardware.stealth_mode) return;
    const t = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(t);
  }, [hardware.stealth_mode]);


  const loadNearby = useCallback(async (refresh = false) => {
    setNearbyLoading(true);
    setNearbyError(false);
    try {
      setNearby(await api.getNearbySupport(refresh));
    } catch {
      setNearbyError(true);
    } finally {
      setNearbyLoading(false);
    }
  }, []);

  useEffect(() => {
    if (section !== "map") return;
    const key = `${gps.lat.toFixed(2)},${gps.lon.toFixed(2)}`;
    if (nearbyKeyRef.current === key) return;
    nearbyKeyRef.current = key;
    loadNearby();
  }, [section, gps.lat, gps.lon, loadNearby]);

  const rotation = ((config.camera_rotation ?? 0) % 360 + 360) % 360;
  const rotateCamera = () =>
    api.updateConfig({ ...config, camera_rotation: (rotation + 90) % 360 }).then(onRefresh);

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

  const locLive = gpsStatus === "live";
  const placeTitle = place?.place_name || place?.street || gps.jurisdiction.split(",")[0];
  const placeSub = place ? [place.neighbourhood, place.city, place.region].filter(Boolean).join(", ") : gps.jurisdiction;
  const elapsed = alertStartedAt ? fmtElapsed(now - alertStartedAt) : "00:00";
  const screenEl = typeof document !== "undefined" ? document.getElementById("phone-screen") : null;
  const showAlertOverlay = isAlert && !alertMinimized;
  const showStealthOverlay = !isAlert && hardware.stealth_mode;

  return (
    <>
      {/* Minimised alert bar */}
      {isAlert && alertMinimized && screenEl &&
        createPortal(
          <button className="alert-bar" style={{ position: "absolute", top: 100, left: 0, right: 0, zIndex: 900 }} onClick={() => setAlertMinimized(false)}>
            <span className="rec-dot" /> Recording evidence — tap to return
            <span className="mono">{elapsed}</span>
          </button>,
          screenEl
        )}

      {/* ---------------- HOME ---------------- */}
      <div className="view" hidden={section !== "home"}>
        <div className="home-hero">
          <span className="home-state">
            <span className={`dot ${hardware.stealth_mode ? "stealth" : ""}`} />
            {hardware.stealth_mode ? "Stealth standby" : armed ? "Listening for your cue" : "Standby"}
          </span>
          <div
            className="sos-wrap"
            style={armed ? { "--mic-ring-scale": 1 + 0.18 * Math.sqrt(micLevel / 100) } as React.CSSProperties : undefined}
          >
            <button className="sos" onClick={handleManualTrigger} disabled={busy || isAlert} aria-label="Start high alert recording">
              Alert
              <small>tap to record</small>
            </button>
          </div>
          <p className="home-caption">
            {armed ? <>Or just say “{config.custom_phrases[0] || "help me"}”</> : "Turn on listening below to trigger by voice"}
          </p>
        </div>

        <button className="home-where" onClick={() => onNavigate("map")}>
          <MapPin size={14} strokeWidth={2} />
          <span className="home-where__text">
            {place?.place_name || place?.street || gps.jurisdiction.split(",")[0]}
            {place?.city ? <span className="home-where__city">, {place.city}</span> : null}
          </span>
          {!locLive && <span className="home-where__note">approx.</span>}
        </button>

        <div className="control-list" role="group" aria-label="Protection settings">
          <div className="control-row">
            <div className="control-text">
              <span className="control-label" id="ctl-listen">Background listening</span>
              <span className="control-hint">
                {armed ? "Listening for safe-words and signs of distress" : "Off. Turn on to catch calls for help"}
              </span>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={armed}
              aria-labelledby="ctl-listen"
              onClick={() => (armed ? disarmDevices() : armDevices())}
            />
          </div>
          <div className="control-row">
            <div className="control-text">
              <span className="control-label" id="ctl-stealth">Stealth</span>
              <span className="control-hint">Clip's light stays off so it can't be noticed</span>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={hardware.stealth_mode}
              aria-labelledby="ctl-stealth"
              onClick={() => api.setStealth(!hardware.stealth_mode).then(onRefresh)}
            />
          </div>
        </div>

        <div className="home-links">
          {lastIncident && (
            <button className="text-link" onClick={() => onOpenVault(lastIncident.id)}>
              Last record ·{" "}
              {new Date(lastIncident.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
              <ChevronRight size={14} />
            </button>
          )}
        </div>
      </div>

      {/* ---------------- LISTEN ---------------- */}
      <div className="view" hidden={section !== "listen"}>
        <h2 className="view-title">Listen</h2>

        <section className="card">
          <div className="video-wrap" style={{ marginBottom: 10 }}>
            <RotatedVideo ref={videoRef} rotation={rotation} aspect={rotation % 180 ? 3 / 4 : 4 / 3} hidden={!cameraStream} autoPlay muted playsInline />
            {cameraStream && isAlert && <span className="rec-badge">REC</span>}
            {!cameraStream && (
              <div className="video-placeholder">
                <div>
                  <CameraOff size={22} strokeWidth={1.5} />
                  <div>Camera turns on during an alert</div>
                </div>
              </div>
            )}
          </div>

          <div className="row-2">
            <button className={`btn ${armed ? "btn-secondary" : "btn-primary"}`} onClick={() => (armed ? disarmDevices() : armDevices())}>
              {armed ? <MicOff size={17} /> : <Mic size={17} />} {armed ? "Stop listening" : "Start listening"}
            </button>
            <button className="btn btn-secondary" aria-pressed={previewCam} onClick={toggleCamPreview}>
              <Camera size={17} /> {previewCam ? "Hide camera" : "Test camera"}
            </button>
          </div>
          {cameraStream && (
            <button className="btn btn-ghost btn-sm btn-block" style={{ marginTop: 6 }} onClick={rotateCamera}>
              <RotateCw size={15} /> Rotate picture
            </button>
          )}
          {deviceStatus && <p className="hint-text" role="status" style={{ marginTop: 10, color: "var(--berry-deep)" }}>{deviceStatus}</p>}
        </section>

        <section className="card">
          <div className="panel-head" style={{ marginBottom: 8 }}>
            <span><Mic size={13} /> Microphone</span>
            <span className="mono">{armed ? `${micLevel}%` : "off"}</span>
          </div>
          <div
            className={`mic-bars ${armed ? "is-live" : ""}`}
            role="meter"
            aria-label="Microphone level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={armed ? micLevel : 0}
            style={{ marginBottom: 14 }}
          >
            {micBars.map((pct, i) => (
              <div key={i} className={`mic-bar ${pct > 62 ? "hot" : ""}`} style={{ height: `${armed ? pct : 8}%` }} />
            ))}
          </div>

          <div className="panel-head" style={{ marginBottom: 6 }}>
            <span>What it hears <span style={{ fontWeight: 400, color: "var(--ink-3)" }}>· newest first</span></span>
            {transcriptFeed.some((t) => t.triggered) && (
              <span className="tag tag--berry-soft">{transcriptFeed.filter((t) => t.triggered).length} triggers</span>
            )}
          </div>
          <div className="transcript-box" aria-live="polite">
            {transcriptFeed.length === 0 && !interimText ? (
              <div className="transcript-empty">{armed ? "Listening…" : "Start listening to see speech here."}</div>
            ) : (
              <>
                {interimText && <div className="transcript-interim" style={{ paddingTop: 0, paddingBottom: 6 }}>{interimText}…</div>}
                {transcriptFeed
                  .slice()
                  .reverse()
                  .map((entry) => (
                    <div key={entry.id} className={`transcript-line ${entry.triggered ? "is-trigger" : ""}`}>
                      <span className="transcript-time">{entry.time.replace(/\s?[AP]M$/i, "")}</span>
                      <span>{entry.text}</span>
                      {entry.triggered ? <span className="tag tag--berry">Trigger</span> : <span />}
                    </div>
                  ))}
              </>
            )}
          </div>
        </section>

        <section className="card" style={{ padding: "4px 16px" }}>
          {(audioDevices.length > 0 || videoDevices.length > 0) && (
            <details className="disclosure">
              <summary>
                <span className="sum-icon"><Camera size={15} /></span>
                Devices
                <span className="chev" style={{ marginLeft: "auto" }}><ChevronDown size={16} /></span>
              </summary>
              <div className="disclosure-body stack">
                {audioDevices.length > 0 && (
                  <div>
                    <label className="field-label" htmlFor="mic-select">Microphone</label>
                    <select
                      id="mic-select"
                      className="select"
                      value={selectedMicId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSelectedMicId(nextId);
                        if (armed) startStandbyMicLoop(nextId).catch(() => {});
                      }}
                    >
                      {audioDevices.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>
                      ))}
                    </select>
                  </div>
                )}
                {videoDevices.length > 0 && (
                  <div>
                    <label className="field-label" htmlFor="cam-select">Camera</label>
                    <select id="cam-select" className="select" value={selectedCamId} onChange={(e) => setSelectedCamId(e.target.value)}>
                      {videoDevices.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </details>
          )}
        </section>
      </div>

      {/* ---------------- MAP ---------------- */}
      <div className="view" hidden={section !== "map"}>
        <h2 className="view-title">Where you are</h2>

        <div className="map-shell">
          <LocationMap lat={gps.lat} lon={gps.lon} accuracy={gps.accuracy_m} live={locLive} visible={section === "map"} />
          <span className="map-badge">
            <span className={`dot ${locLive ? "" : "is-default"}`} />
            {locLive ? "Live from this device" : gpsStatus === "pending" ? "Finding you…" : "Default location"}
          </span>
        </div>

        <section className="card">
          <p className="place-name">{placeTitle}</p>
          <p className="place-sub">{placeSub}</p>
          <div className="facts" style={{ marginTop: 14 }}>
            <div className="fact">
              <div className="fact-label">Accuracy</div>
              <div className="fact-value">±{Math.round(gps.accuracy_m)} m</div>
            </div>
            <div className="fact">
              <div className="fact-label">Updated</div>
              <div className="fact-value">{new Date(gps.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>
            </div>
            <div className="fact">
              <div className="fact-label">Coords</div>
              <div className="fact-value mono" style={{ fontSize: "0.74rem" }}>{gps.lat.toFixed(4)}, {gps.lon.toFixed(4)}</div>
            </div>
          </div>
          {!locLive && (
            <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={onRequestLocation}>
              <Crosshair size={17} /> Use my location
            </button>
          )}
          {gpsStatus === "denied" && (
            <p className="hint-text" style={{ marginTop: 8, fontSize: "0.78rem" }}>
              Location is blocked for this browser. Allow it in site settings, or open the app in Chrome.
            </p>
          )}
        </section>

        <section className="card" aria-labelledby="nearby-title">
          <div className="card-head" style={{ marginBottom: 4 }}>
            <h3 className="card-title" id="nearby-title">Support near you</h3>
            <button
              className="btn btn-ghost btn-sm"
              aria-label="Search again"
              disabled={nearbyLoading}
              onClick={() => loadNearby(true)}
            >
              <RefreshCw size={13} style={nearbyLoading ? { animation: "spin 0.9s linear infinite" } : undefined} />
            </button>
          </div>
          {nearbyLoading && !nearby && <p className="hint-text">Looking up local services and rules…</p>}
          {nearbyError && !nearby && <p className="hint-text">Couldn't search right now. Try again in a moment.</p>}
          {nearby && (
            <>
              <ResourceList resources={nearby.local_resources ?? []} limit={4} />
              {!!nearby.evidence_preservation_rules?.length && (
                <details className="disclosure" style={{ borderTop: "1px solid var(--line)" }}>
                  <summary>
                    <span className="sum-icon"><ShieldCheck size={15} /></span>
                    Keep evidence safe here
                    <span className="chev" style={{ marginLeft: "auto" }}><ChevronDown size={16} /></span>
                  </summary>
                  <div className="disclosure-body">
                    <ul className="step-list">
                      {nearby.evidence_preservation_rules.map((r, i) => <li key={i}>{r}</li>)}
                    </ul>
                  </div>
                </details>
              )}
              <p className="source-note">
                {nearby.webrouter_provider.startsWith("Nimble WebRouter")
                  ? `Found for ${nearby.jurisdiction} with Nimble WebRouter.`
                  : "Built-in guide (live search unavailable)."}{" "}
                Confirm details with each service.
              </p>
            </>
          )}
        </section>

        <section className="card" style={{ padding: "4px 16px" }}>
          <details className="disclosure">
            <summary>
              <span className="sum-icon"><MapPin size={15} /></span>
              Set location manually
              <span className="chev" style={{ marginLeft: "auto" }}><ChevronDown size={16} /></span>
            </summary>
            <div className="disclosure-body row-2">
              {PRESET_GPS.map((loc) => (
                <button
                  key={loc.label}
                  type="button"
                  className="btn btn-secondary btn-sm btn-block"
                  onClick={() => api.updateGps(loc.lat, loc.lon, loc.jurisdiction, 15).then(onRefresh)}
                >
                  {loc.label}
                </button>
              ))}
            </div>
          </details>
        </section>
      </div>

      {/* ---------------- FULL-SCREEN: HIGH ALERT ---------------- */}
      {showAlertOverlay && screenEl &&
        createPortal(
          <div className="overlay overlay--alert" role="alertdialog" aria-modal="true" aria-labelledby="alert-title">
            <div className="overlay-top">
              <span className="overlay-pill"><span className="rec-dot" /> Recording</span>
              <button className="overlay-icon-btn" aria-label="Minimise" onClick={() => setAlertMinimized(true)}>
                <Minimize2 size={17} />
              </button>
            </div>

            <div className="overlay-center">
              <div className="overlay-timer">{elapsed}</div>
              <h2 className="overlay-title" id="alert-title">High alert</h2>
              <p className="overlay-sub">Saving video, audio and your location.</p>

              <div className="overlay-video-wrap">
                <RotatedVideo ref={overlayVideoRef} rotation={rotation} aspect={16 / 10} radius={16} hidden={!cameraStream} autoPlay muted playsInline />
                {!cameraStream && <div className="overlay-video-empty">{deviceStatus || "Starting camera…"}</div>}
              </div>

              <div className="overlay-stats">
                <div className={`overlay-stat ${cameraStream ? "" : "off"}`}><Camera size={16} />Video</div>
                <div className={`overlay-stat ${armed || cameraStream ? "" : "off"}`}><Mic size={16} />Audio</div>
                <div className="overlay-stat"><MapPin size={16} />{locLive ? "Live GPS" : "GPS"}</div>
                <div className="overlay-stat"><Send size={16} />{activeIncident?.dispatched_messages.length ?? config.emergency_contacts.length} told</div>
              </div>
            </div>

            <div className="overlay-actions">
              <button className="btn btn-light" style={{ minHeight: 56 }} onClick={handleReturnStandby} disabled={busy}>
                <ShieldCheck size={19} /> I'm safe — stop
              </button>
              {activeIncident && (
                <button
                  className="btn btn-on-dark"
                  onClick={() => {
                    setAlertMinimized(true);
                    onOpenVault(activeIncident.id);
                  }}
                >
                  Help & next steps
                </button>
              )}
            </div>
          </div>,
          screenEl
        )}

      {/* ---------------- FULL-SCREEN: STEALTH ---------------- */}
      {showStealthOverlay && screenEl &&
        createPortal(
          <div className="overlay overlay--stealth" role="dialog" aria-modal="true" aria-label="Stealth mode">
            <div className="overlay-center" style={{ alignItems: "center" }}>
              <div className="stealth-clock">
                {new Date(now).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/i, "")}
              </div>
              <div className="stealth-date">{new Date(now).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</div>
              <div className="stealth-note"><Lock size={12} /> Stealth on · {armed ? "listening" : "standby"}</div>
            </div>
            <div className="overlay-actions">
              <button className="btn btn-on-dark" onClick={() => api.setStealth(false).then(onRefresh)}>
                Exit stealth
              </button>
            </div>
          </div>,
          screenEl
        )}
    </>
  );
};
