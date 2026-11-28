export type AlertState = "STANDBY" | "HIGH_ALERT";

export interface GpsPoint {
  lat: number;
  lon: number;
  accuracy_m: number;
  jurisdiction: string;
  timestamp: string;
}

export interface HardwareStatus {
  state: AlertState;
  stealth_mode: boolean;
  led_color: "GREEN" | "RED" | "OFF";
  haptic_active: boolean;
  vibrating: boolean;
  haptic_pulse_count: number;
  esp32_connected: boolean;
  esp32_mode: "PHYSICAL" | "DIGITAL_TWIN";
  esp32_base_url: string;
  mic_connected: boolean;
  mic_on: boolean;
  mic_source: string;
  webcam_connected: boolean;
  camera_on: boolean;
  webcam_source: string;
  last_transition_source: string;
  ble_state?: "off" | "starting" | "scanning" | "connecting" | "connected" | "error";
  ble_device?: string;
  ble_error?: string;
  ble_last_packet?: string;
  last_updated: string;
}

export interface TriggerConfig {
  custom_phrases: string[];
  excluded_phrases: string[];
  emergency_contacts: string[];
  alert_webhook_url: string;
  sensitivity: number;
  activity_context: string;
  auto_fetch_legal_packet: boolean;
  gemini_review_consent?: boolean;
  camera_rotation?: number;
}

export interface TriggerEvaluation {
  triggered: boolean;
  confidence: number;
  trigger_type: "none" | "custom_safeword" | "non_consent_distress" | "near_miss";
  matched_cue: string;
  transcript_snippet: string;
  near_miss: boolean;
  rationale: string;
  model_used: string;
  analysis_mode: "live_gemini" | "offline_heuristic";
}

export interface StandbyBufferStatus {
  rolling_chunks_in_ram: number;
  max_chunks: number;
  chunk_seconds: number;
  disk_persisted_bytes: number;
  last_checked_at: string | null;
  last_evaluation: TriggerEvaluation | null;
}

export interface NearMissLog {
  id: string;
  timestamp: string;
  transcript_snippet: string;
  matched_cue: string;
  confidence: number;
  activity_context: string;
  user_label: "false_alarm" | "valid_test" | "unreviewed";
  notes: string;
}

export interface CalibrationReport {
  generated_at: string;
  model_used: string;
  analysis_mode: "live_gemini" | "offline_heuristic";
  summary: string;
  recommended_sensitivity: number;
  suggested_exclusions: string[];
  activity_insights: string[];
  false_positive_rate_estimate: number;
}

export interface TranscriptCue {
  timestamp_offset: string;
  speaker: string;
  text: string;
  is_non_consent_cue: boolean;
  cue_category: string;
}

export interface DispatchedMessage {
  recipient: string;
  channel: string;
  body: string;
  sent_at: string;
  delivered: boolean;
}

export interface LegalResourceLink {
  title: string;
  url: string;
  snippet: string;
  category:
    | "recording_law"
    | "sane_hospital"
    | "crisis_hotline"
    | "evidence_guide"
    | "evidence_preservation"
    | "local_support"
    | "reporting";
}

export interface LocalResource {
  name: string;
  kind: "crisis_line" | "treatment_centre" | "support_centre" | "police" | "legal_aid" | "other";
  phone: string;
  address: string;
  url: string;
  note: string;
}

export interface LegalPacket {
  generated_at: string;
  jurisdiction: string;
  coordinates: { lat: number; lon: number };
  webrouter_provider: string;
  recording_consent_rule: string;
  evidence_admissibility_summary: string;
  sane_hospital_locations: string[];
  crisis_hotlines: string[];
  actionable_next_steps: string[];
  chain_of_custody_notes: string;
  extracted_sources: LegalResourceLink[];
  synthesis_mode: "live_gemini" | "offline_heuristic";
  evidence_preservation_rules?: string[];
  local_resources?: LocalResource[];
  webrouter_queries?: string[];
}

export interface IncidentRecord {
  id: string;
  created_at: string;
  status: "ACTIVE_RECORDING" | "SECURED";
  trigger_source: string;
  trigger_reason: string;
  matched_cue: string;
  confidence: number;
  activity_context: string;
  gps_trail: GpsPoint[];
  audio_file: string | null;
  video_file: string | null;
  audio_sha256: string | null;
  video_sha256: string | null;
  manifest_sha256: string | null;
  transcript_summary: string;
  transcript_cues: TranscriptCue[];
  dispatched_messages: DispatchedMessage[];
  legal_packet: LegalPacket | null;
  supabase_synced: boolean;
  extra?: {
    firebase?: { synced: boolean; synced_at?: string; storage_paths?: Record<string, string>; error?: string };
    [key: string]: unknown;
  };
}

export interface HashVerificationResult {
  incident_id: string;
  verified: boolean;
  audio_match: boolean | null;
  video_match: boolean | null;
  manifest_match: boolean;
  expected_manifest_sha256: string | null;
  computed_manifest_sha256: string;
  checked_at: string;
}

export interface PlaceInfo {
  place_name: string;
  street: string;
  neighbourhood: string;
  city: string;
  region: string;
  country: string;
  jurisdiction: string;
  display: string;
}

export interface AppSnapshot {
  hardware: HardwareStatus;
  gps: GpsPoint;
  place?: PlaceInfo | null;
  standby_buffer: StandbyBufferStatus;
  trigger_config: TriggerConfig;
  active_incident_id: string | null;
}
