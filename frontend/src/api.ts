import type {
  AppSnapshot,
  CalibrationReport,
  GpsPoint,
  HardwareStatus,
  HashVerificationResult,
  IncidentRecord,
  LegalPacket,
  NearMissLog,
  StandbyBufferStatus,
  TriggerConfig,
  TriggerEvaluation,
} from "./types";

// Fail fast instead of hanging forever if the backend is stuck, so the app can say so.
const REQUEST_TIMEOUT_MS = 10_000;
const SLOW_PATHS = ["/legal-packet", "/legal/nearby", "/analyze", "/gemini/check"];

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const timeout = SLOW_PATHS.some((p) => url.includes(p)) ? 90_000 : REQUEST_TIMEOUT_MS;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeout);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
      ...init,
      signal: ctrl.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json() as Promise<T>;
}

export const api = {
  getHealth: () =>
    jsonReq<{
      ok: boolean;
      has_gemini_key: boolean;
      trigger_model: string;
      analysis_model: string;
      has_supabase: boolean;
      incident_count: number;
    }>("/api/health"),

  getState: () => jsonReq<AppSnapshot>("/api/state"),

  triggerHighAlert: (reason = "Manual claw-clip trigger", source = "companion_button", confidence?: number) =>
    jsonReq<{ hardware: HardwareStatus; incident: IncidentRecord }>("/api/hardware/trigger", {
      method: "POST",
      body: JSON.stringify({ reason, source, confidence }),
    }),

  returnToStandby: () =>
    jsonReq<{ hardware: HardwareStatus; closed_incident: IncidentRecord | null }>("/api/hardware/standby", {
      method: "POST",
    }),

  setStealth: (enabled: boolean) =>
    jsonReq<HardwareStatus>("/api/hardware/stealth", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),

  sendEsp32Mode: (mode: "stealth" | "standby" | "high-alert", stealth?: boolean) =>
    jsonReq<HardwareStatus>("/api/hardware/esp32-event", {
      method: "POST",
      body: JSON.stringify({ mode, stealth, source: "esp32_sync" }),
    }),


  configureEsp32: (esp32_base_url: string) =>
    jsonReq<HardwareStatus>("/api/hardware/esp32-config", {
      method: "POST",
      body: JSON.stringify({ esp32_base_url }),
    }),

  updateSensors: (payload: {
    mic_connected?: boolean;
    webcam_connected?: boolean;
    mic_source?: string;
    webcam_source?: string;
  }) =>
    jsonReq<HardwareStatus>("/api/hardware/sensors", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateGps: (lat: number, lon: number, jurisdiction = "", accuracy_m = 6.5) =>
    jsonReq<GpsPoint>("/api/gps", {
      method: "POST",
      body: JSON.stringify({ lat, lon, accuracy_m, jurisdiction }),
    }),

  simulateCue: (utterance: string) =>
    jsonReq<{
      evaluation: TriggerEvaluation;
      incident: IncidentRecord | null;
      standby_buffer: StandbyBufferStatus;
      hardware: HardwareStatus;
    }>("/api/audio/simulate-cue", {
      method: "POST",
      body: JSON.stringify({ utterance }),
    }),

  uploadStandbyAudio: async (blob: Blob, transcriptHint = "") => {
    const form = new FormData();
    form.append("file", blob, "standby_chunk.webm");
    form.append("transcript_hint", transcriptHint);
    const res = await fetch("/api/audio/standby-chunk", { method: "POST", body: form });
    if (!res.ok) throw new Error(await res.text());
    return res.json() as Promise<{
      evaluation: TriggerEvaluation;
      incident: IncidentRecord | null;
      standby_buffer: StandbyBufferStatus;
      hardware: HardwareStatus;
    }>;
  },

  uploadIncidentMedia: async (incidentId: string, kind: "audio" | "video", blob: Blob) => {
    const form = new FormData();
    form.append("kind", kind);
    form.append("file", blob, `evidence_${kind}.webm`);
    const res = await fetch(`/api/incidents/${incidentId}/media`, { method: "POST", body: form });
    if (!res.ok) throw new Error(await res.text());
    return res.json() as Promise<IncidentRecord>;
  },

  getConfig: () => jsonReq<TriggerConfig>("/api/calibration/config"),

  updateConfig: (cfg: TriggerConfig) =>
    jsonReq<TriggerConfig>("/api/calibration/config", {
      method: "PUT",
      body: JSON.stringify(cfg),
    }),

  getNearMisses: () => jsonReq<NearMissLog[]>("/api/calibration/near-misses"),

  labelNearMiss: (id: string, user_label: "false_alarm" | "valid_test" | "unreviewed") =>
    jsonReq<NearMissLog>(`/api/calibration/near-misses/${id}/label`, {
      method: "POST",
      body: JSON.stringify({ user_label }),
    }),

  analyzeCalibration: () =>
    jsonReq<CalibrationReport>("/api/calibration/analyze", { method: "POST" }),

  listIncidents: () => jsonReq<IncidentRecord[]>("/api/incidents"),

  verifyIncident: (id: string) =>
    jsonReq<HashVerificationResult>(`/api/incidents/${id}/verify`),

  getNearbySupport: (refresh = false) =>
    jsonReq<LegalPacket>(`/api/legal/nearby${refresh ? "?refresh=true" : ""}`),

  analyzeIncident: (id: string) =>
    jsonReq<IncidentRecord>(`/api/incidents/${id}/analyze`, { method: "POST" }),

  refreshLegalPacket: (id: string) =>
    jsonReq<IncidentRecord>(`/api/incidents/${id}/legal-packet`, { method: "POST" }),
};
