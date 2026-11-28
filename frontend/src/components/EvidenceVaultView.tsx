import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  EyeOff,
  LifeBuoy,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  Fingerprint,
  Hospital,
  ListChecks,
  Lock,
  MapPin,
  MessageSquare,
  Mic,
  PhoneCall,
  RefreshCw,
  Scale,
  ShieldCheck,
  Video,
} from "lucide-react";
import { api } from "../api";
import { ResourceList } from "./ResourceList";
import { RotatedVideo } from "./RotatedVideo";
import type { HashVerificationResult, IncidentRecord, TriggerConfig } from "../types";

interface Props {
  incidents: IncidentRecord[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onRefresh: () => Promise<void>;
  config: TriggerConfig | null;
  onExit: () => void;
}

type VaultFilter = "all" | "video" | "spoken" | "tapped";
const PAGE = 8;

const SYSTEM_CUES = new Set(["MANUAL_TRIGGER", "ESP32_HIGH_ALERT", "ACTIVE_HIGH_ALERT"]);

const triggerLabel = (inc: IncidentRecord) => {
  if (inc.trigger_source === "edge_impulse") return { text: `${inc.matched_cue} detected`, spoken: false };
  const spoken = inc.transcript_cues.find((c) => c.is_non_consent_cue && !SYSTEM_CUES.has(c.text));
  if (spoken) return { text: spoken.text, spoken: true };
  if (inc.matched_cue && !SYSTEM_CUES.has(inc.matched_cue)) return { text: inc.matched_cue, spoken: true };
  if (inc.trigger_source.includes("panic")) return { text: "Panic button held on the clip", spoken: false };
  if (inc.trigger_source.includes("esp32")) return { text: "Alert from the clip", spoken: false };
  return { text: "Alert button tapped", spoken: false };
};

const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

const Chev = () => (
  <span className="chev">
    <ChevronRight size={16} />
  </span>
);

const ACK_KEY = "grabbit.vault.acknowledged";
const readAck = () => {
  try {
    return sessionStorage.getItem(ACK_KEY) === "1";
  } catch {
    return false;
  }
};

export const EvidenceVaultView: React.FC<Props> = ({ incidents, selectedId, onSelect, onRefresh, config, onExit }) => {
  const [acknowledged, setAcknowledged] = useState(readAck);
  const [consentDraft, setConsentDraft] = useState(!!config?.gemini_review_consent);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [analyzing, setAnalyzing] = useState(false);
  const [verification, setVerification] = useState<HashVerificationResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [refreshingLegal, setRefreshingLegal] = useState(false);
  const [filter, setFilter] = useState<VaultFilter>("all");
  const [shown, setShown] = useState(PAGE);

  const selected = selectedId ? incidents.find((i) => i.id === selectedId) ?? null : null;

  useEffect(() => {
    setVerification(null);
  }, [selected?.id]);

  /* ------------------------ Sensitive content gate ----------------------- */
  if (!acknowledged && incidents.length > 0) {
    const enter = async () => {
      if (config && consentDraft !== !!config.gemini_review_consent) {
        await api.updateConfig({ ...config, gemini_review_consent: consentDraft });
        await onRefresh();
      }
      try {
        sessionStorage.setItem(ACK_KEY, "1");
      } catch {
        // per-visit only
      }
      setAcknowledged(true);
    };
    return (
      <section className="gate" aria-labelledby="gate-title">
        <div className="gate-icon" aria-hidden="true">
          <EyeOff size={26} strokeWidth={1.75} />
        </div>
        <p className="gate-eyebrow">Sensitive content</p>
        <h2 className="gate-title" id="gate-title">These recordings may be hard to see</h2>
        <p className="gate-body">
          The vault holds video, audio and words from moments that may have been frightening or painful. Looking back can
          bring up strong feelings, as if it's happening again. That's a normal reaction.
        </p>
        <ul className="gate-list">
          <li>Go at your own pace. You can stop at any time.</li>
          <li>Video and audio stay hidden until you choose to play them.</li>
          <li>You might want someone you trust with you.</li>
        </ul>

        <div className="gate-support">
          <PhoneCall size={16} />
          <span>
            Need to talk now? <strong>Sexual Assault Support Centre of Waterloo Region</strong>, 24/7:{" "}
            <a href="tel:5197418633">519-741-8633</a>
          </span>
        </div>

        <div className="gate-consent">
          <p className="gate-consent-title">Gemini AI review (optional)</p>
          <p className="gate-consent-body">
            With your permission, your recordings' audio is sent to Google's Gemini API to write a transcript and point out words
            that show you didn't consent, for your legal guide. Without it, nothing leaves this device for analysis.
          </p>
          <label className="gate-check">
            <input type="checkbox" checked={consentDraft} onChange={(e) => setConsentDraft(e.target.checked)} />
            <span>I agree to let Gemini review my recordings. I can turn this off any time in Settings.</span>
          </label>
        </div>

        <div className="stack" style={{ marginTop: 18 }}>
          <button className="btn btn-primary" style={{ minHeight: 52 }} onClick={enter}>
            I understand, open the vault
          </button>
          <button className="btn btn-ghost" onClick={onExit}>
            Not now
          </button>
        </div>
      </section>
    );
  }

  /* ----------------------------- Empty ----------------------------- */
  if (incidents.length === 0) {
    return (
      <>
        <h2 className="view-title">Vault</h2>
        <section className="card empty-state">
          <div className="empty-icon">
            <Lock size={22} strokeWidth={1.75} />
          </div>
          <h3 className="card-title" style={{ marginBottom: 6 }}>Nothing saved yet</h3>
          <p className="hint-text">Recordings from an alert are sealed here.</p>
        </section>
      </>
    );
  }

  /* ----------------------------- List ------------------------------ */
  if (!selected) {
    const counts = {
      all: incidents.length,
      video: incidents.filter((i) => !!i.video_file).length,
      spoken: incidents.filter((i) => triggerLabel(i).spoken).length,
      tapped: incidents.filter((i) => !triggerLabel(i).spoken).length,
    };
    const filtered = incidents.filter((i) =>
      filter === "all" ? true : filter === "video" ? !!i.video_file : filter === "spoken" ? triggerLabel(i).spoken : !triggerLabel(i).spoken
    );
    const visible = filtered.slice(0, shown);

    const dayKey = (iso: string) => new Date(iso).toDateString();
    const dayLabel = (iso: string) => {
      const d = new Date(iso);
      const today = new Date();
      const yest = new Date();
      yest.setDate(today.getDate() - 1);
      if (d.toDateString() === today.toDateString()) return "Today";
      if (d.toDateString() === yest.toDateString()) return "Yesterday";
      return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
    };
    const groups: { key: string; label: string; items: IncidentRecord[] }[] = [];
    for (const inc of visible) {
      const key = dayKey(inc.created_at);
      const g = groups.find((x) => x.key === key);
      if (g) g.items.push(inc);
      else groups.push({ key, label: dayLabel(inc.created_at), items: [inc] });
    }

    const FILTERS: { id: VaultFilter; label: string }[] = [
      { id: "all", label: "All" },
      { id: "video", label: "Video" },
      { id: "spoken", label: "Spoken" },
      { id: "tapped", label: "Tapped" },
    ];

    return (
      <>
        <h2 className="view-title">Vault</h2>

        <div className="segmented" role="tablist" aria-label="Filter records">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={filter === f.id}
              className="segmented-btn"
              onClick={() => {
                setFilter(f.id);
                setShown(PAGE);
              }}
            >
              {f.label} <span className="segmented-count">{counts[f.id]}</span>
            </button>
          ))}
        </div>

        {filtered.length === 0 && <p className="hint-text" style={{ textAlign: "center", padding: 24 }}>No records here.</p>}

        {groups.map((g) => (
          <section key={g.key} className="day-group" aria-label={g.label}>
            <div className="day-head">
              <span>{g.label}</span>
              <span>{g.items.length}</span>
            </div>
            <div className="row-list">
              {g.items.map((inc) => {
                const label = triggerLabel(inc);
                const live = inc.status === "ACTIVE_RECORDING";
                return (
                  <button key={inc.id} type="button" className="row-item" onClick={() => onSelect(inc.id)}>
                    <span className="row-time">
                      {new Date(inc.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?([AP]M)$/i, "")}
                    </span>
                    <span className="row-main">
                      <span className="row-title">{label.spoken ? `“${label.text}”` : label.text}</span>
                      <span className="row-sub">{inc.gps_trail[0]?.jurisdiction.split(",")[0] ?? "Unknown place"}</span>
                    </span>
                    <span className="row-icons" aria-label={`${inc.video_file ? "video, " : ""}${inc.audio_file ? "audio" : ""}`}>
                      {live && <span className="tag tag--berry">Live</span>}
                      {inc.video_file && <Video size={14} />}
                      {inc.audio_file && <Mic size={14} />}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}

        {filtered.length > shown && (
          <button className="btn btn-ghost" onClick={() => setShown((n) => n + PAGE)}>
            Show {Math.min(PAGE, filtered.length - shown)} more
          </button>
        )}
      </>
    );
  }

  /* ----------------------------- Detail ---------------------------- */
  const label = triggerLabel(selected);
  const live = selected.status === "ACTIVE_RECORDING";
  const fb = selected.extra?.firebase;
  const packet = selected.legal_packet;
  const speech = selected.transcript_cues.filter((c) => !SYSTEM_CUES.has(c.text));

  return (
    <>
      <button className="back-btn" onClick={() => onSelect(null)}>
        <ArrowLeft size={16} /> All records
      </button>

      {/* Media first */}
      <section className="card" style={{ padding: 10 }}>
        <div className="media-veil-wrap">
        {selected.video_file ? (
            <RotatedVideo
              withControls
              playsInline
              rotation={((config?.camera_rotation ?? 0) % 360 + 360) % 360}
              aspect={(config?.camera_rotation ?? 0) % 180 ? 3 / 4 : 4 / 3}
              src={`/api/media/${selected.video_file}?v=${(selected.video_sha256 || "").slice(0, 10)}`}
            />
          ) : (
            <div className="video-placeholder">
              <div>
                <Video size={22} strokeWidth={1.5} />
                <div>{live ? "Video appears here within a few seconds…" : "No video. The camera wasn't available."}</div>
              </div>
            </div>
          )}
          {selected.audio_file && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
              <span className="tile-icon" style={{ width: 30, height: 30, flexShrink: 0 }}>
                <Mic size={15} />
              </span>
              <audio controls src={`/api/media/${selected.audio_file}?v=${(selected.audio_sha256 || "").slice(0, 10)}`} style={{ width: "100%", height: 36 }} />
            </div>
          )}
            {!revealed[selected.id] && (selected.video_file || selected.audio_file) && (
            <button className="media-veil" onClick={() => setRevealed((r) => ({ ...r, [selected.id]: true }))}>
              <EyeOff size={20} />
              <span className="media-veil-title">Recording hidden</span>
              <span className="media-veil-sub">Tap to show when you're ready</span>
            </button>
          )}
        </div>
      </section>

      {/* What triggered it */}
      <section className="card quote-card">
        <p className="eyebrow" style={{ color: "var(--berry-deep)" }}>
          {label.spoken ? "Trigger heard" : "How it started"}
        </p>
        <p className="quote-text">{label.spoken ? `“${label.text}”` : label.text}</p>
      </section>

      <div className="facts">
        <div className="fact">
          <div className="fact-label">When</div>
          <div className="fact-value">
            {new Date(selected.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            <span style={{ display: "block", fontSize: "0.72rem", color: "var(--ink-3)", fontWeight: 400 }}>
              {new Date(selected.created_at).toLocaleDateString([], { month: "short", day: "numeric" })}
            </span>
          </div>
        </div>
        <div className="fact">
          <div className="fact-label">Where</div>
          <div className="fact-value">{selected.gps_trail[0]?.jurisdiction.split(",")[0] ?? "—"}</div>
        </div>
        <div className="fact">
          <div className="fact-label">Backup</div>
          <div className="fact-value">{fb?.synced ? "Firebase" : selected.supabase_synced ? "Cloud" : "This device"}</div>
        </div>
      </div>

      {/* Verify */}
      <button
        className="btn btn-secondary"
        disabled={verifying}
        onClick={async () => {
          setVerifying(true);
          try {
            setVerification(await api.verifyIncident(selected.id));
          } finally {
            setVerifying(false);
          }
        }}
      >
        <ShieldCheck size={17} /> {verifying ? "Checking…" : "Check it hasn't been altered"}
      </button>
      {verification && (
        <div className={`verify-result ${verification.verified ? "ok" : "bad"}`} role="status">
          {verification.verified ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
          {verification.verified ? "Untouched since it was recorded" : "Changed since recording"}
        </div>
      )}

      {/* Everything else, tucked away */}
      <section className="card" style={{ padding: "2px 16px" }}>
        {speech.length > 0 && (
          <details className="disclosure" open>
            <summary>
              <span className="sum-icon"><MessageSquare size={15} /></span>
              What was said
              <span className="sum-meta">
                {speech.filter((c) => c.is_non_consent_cue).length} trigger{speech.filter((c) => c.is_non_consent_cue).length === 1 ? "" : "s"}
              </span>
              <Chev />
            </summary>
            <div className="disclosure-body">
              {config?.gemini_review_consent && !selected.extra?.gemini_reviewed_at && (
                <button
                  className="btn btn-secondary btn-sm"
                  style={{ marginBottom: 8 }}
                  disabled={analyzing}
                  onClick={async () => {
                    setAnalyzing(true);
                    try {
                      await api.analyzeIncident(selected.id);
                      await onRefresh();
                    } finally {
                      setAnalyzing(false);
                    }
                  }}
                >
                  {analyzing ? "Transcribing…" : "Transcribe with Gemini"}
                </button>
              )}
              {speech.map((cue, idx) => (
                <div key={idx} className={`cue-row ${cue.is_non_consent_cue ? "flagged" : ""}`}>
                  <span className="mono" style={{ fontSize: "0.74rem", color: "var(--ink-3)" }}>{cue.timestamp_offset}</span>
                  <span className="cue-text">
                    {cue.text} {cue.is_non_consent_cue && <span className="tag tag--berry" style={{ marginLeft: 4 }}>Trigger</span>}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}

        {packet && (
          <>
            {!!packet.local_resources?.length && (
              <details className="disclosure" open>
                <summary>
                  <span className="sum-icon"><LifeBuoy size={15} /></span>
                  Help near you
                  <span className="sum-meta">{packet.local_resources.length}</span>
                  <Chev />
                </summary>
                <div className="disclosure-body">
                  <ResourceList resources={packet.local_resources} />
                </div>
              </details>
            )}

            {!!packet.evidence_preservation_rules?.length && (
              <details className="disclosure">
                <summary>
                  <span className="sum-icon"><ShieldCheck size={15} /></span>
                  Keep evidence safe
                  <span className="sum-meta">{packet.jurisdiction.split(",").slice(-2).join(",").trim()}</span>
                  <Chev />
                </summary>
                <div className="disclosure-body">
                  <ul className="step-list">
                    {packet.evidence_preservation_rules.map((r, idx) => <li key={idx}>{r}</li>)}
                  </ul>
                </div>
              </details>
            )}

            <details className="disclosure">
              <summary>
                <span className="sum-icon"><PhoneCall size={15} /></span>
                Talk to someone
                <Chev />
              </summary>
              <div className="disclosure-body">
                <ul className="step-list">
                  {packet.crisis_hotlines.map((line, idx) => <li key={idx}>{line}</li>)}
                </ul>
              </div>
            </details>

            <details className="disclosure">
              <summary>
                <span className="sum-icon"><Hospital size={15} /></span>
                Nearby care
                <Chev />
              </summary>
              <div className="disclosure-body">
                <ul className="step-list">
                  {packet.sane_hospital_locations.map((loc, idx) => <li key={idx}>{loc}</li>)}
                </ul>
              </div>
            </details>

            <details className="disclosure">
              <summary>
                <span className="sum-icon"><ListChecks size={15} /></span>
                Next steps
                <Chev />
              </summary>
              <div className="disclosure-body">
                <ol className="step-list">
                  {packet.actionable_next_steps.map((step, idx) => <li key={idx}>{step}</li>)}
                </ol>
              </div>
            </details>

            <details className="disclosure">
              <summary>
                <span className="sum-icon"><Scale size={15} /></span>
                Your rights
                <Chev />
              </summary>
              <div className="disclosure-body">
                <p className="hint-text">{packet.recording_consent_rule}</p>
                {packet.extracted_sources.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    {packet.extracted_sources.map((src, idx) => (
                      <a key={idx} href={src.url} target="_blank" rel="noreferrer" className="source-link">
                        <span>{src.title}</span>
                        <ExternalLink size={13} />
                      </a>
                    ))}
                  </div>
                )}
                <p className="source-note">
                  {packet.webrouter_provider.startsWith("Nimble WebRouter")
                    ? `Found for ${packet.jurisdiction} with ${packet.webrouter_provider}${packet.synthesis_mode === "live_gemini" ? ", summarised by Gemini" : ""}. Always confirm with the service directly.`
                    : "Built-in guide (live lookup unavailable). Always confirm with the service directly."}
                </p>
                <button
                  className="btn btn-ghost btn-sm"
                  style={{ marginTop: 8 }}
                  disabled={refreshingLegal}
                  onClick={async () => {
                    setRefreshingLegal(true);
                    try {
                      await api.refreshLegalPacket(selected.id);
                      await onRefresh();
                    } finally {
                      setRefreshingLegal(false);
                    }
                  }}
                >
                  <RefreshCw size={13} style={refreshingLegal ? { animation: "spin 0.9s linear infinite" } : undefined} />
                  {refreshingLegal ? "Updating…" : "Refresh for this location"}
                </button>
              </div>
            </details>
          </>
        )}

        {selected.dispatched_messages.length > 0 && (
          <details className="disclosure">
            <summary>
              <span className="sum-icon"><MessageSquare size={15} /></span>
              People notified
              <span className="sum-meta">{selected.dispatched_messages.length}</span>
              <Chev />
            </summary>
            <div className="disclosure-body">
              {selected.dispatched_messages.map((msg, idx) => (
                <div key={idx} className="message-row">
                  <div className="message-head">
                    <span>{msg.recipient}</span>
                    <span className={`tag ${msg.delivered ? "tag--jasmine" : "tag--berry-soft"}`}>{msg.delivered ? "Sent" : "Failed"}</span>
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}

        <details className="disclosure">
          <summary>
            <span className="sum-icon"><MapPin size={15} /></span>
            Location trail
            <span className="sum-meta">{selected.gps_trail.length} points</span>
            <Chev />
          </summary>
          <div className="disclosure-body">
            {selected.gps_trail.map((g, idx) => (
              <div key={idx} className="cue-row" style={{ gridTemplateColumns: "64px 1fr" }}>
                <span className="mono" style={{ fontSize: "0.72rem", color: "var(--ink-3)" }}>
                  {new Date(g.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }).replace(/\s?[AP]M$/i, "")}
                </span>
                <span className="mono" style={{ fontSize: "0.78rem" }}>
                  {g.lat.toFixed(5)}, {g.lon.toFixed(5)} <span style={{ color: "var(--ink-3)" }}>±{Math.round(g.accuracy_m)}m</span>
                </span>
              </div>
            ))}
          </div>
        </details>

        <details className="disclosure">
          <summary>
            <span className="sum-icon"><Fingerprint size={15} /></span>
            Digital fingerprint
            <Chev />
          </summary>
          <div className="disclosure-body">
            <div className="hash-box">{selected.manifest_sha256}</div>
          </div>
        </details>
      </section>
    </>
  );
};
