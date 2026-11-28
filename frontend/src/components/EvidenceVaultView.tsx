import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Hospital,
  Lock,
  MessageSquare,
  PhoneCall,
  RefreshCw,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { api } from "../api";
import type { HashVerificationResult, IncidentRecord } from "../types";

interface Props {
  incidents: IncidentRecord[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRefresh: () => Promise<void>;
}

export const EvidenceVaultView: React.FC<Props> = ({
  incidents,
  selectedId,
  onSelect,
  onRefresh,
}) => {
  const [verification, setVerification] = useState<HashVerificationResult | null>(null);
  const [refreshingLegal, setRefreshingLegal] = useState(false);

  const selected = incidents.find((i) => i.id === selectedId) ?? incidents[0] ?? null;

  useEffect(() => {
    setVerification(null);
  }, [selected?.id]);

  if (incidents.length === 0) {
    return (
      <section className="card card-purple" style={{ textAlign: "center", padding: "36px 20px" }}>
        <Lock size={30} style={{ marginBottom: 10 }} />
        <h2 className="section-title" style={{ justifyContent: "center" }}>
          Evidence Vault Empty
        </h2>
        <p className="hint-text" style={{ marginBottom: 0 }}>
          Trigger High Alert in Guard to seal camera, mic, GPS, messages, and legal steps here.
        </p>
      </section>
    );
  }

  return (
    <>
      <section className="card card-purple">
        <h2 className="section-title">Recorded Incidents ({incidents.length})</h2>
        <div className="chip-wrap" style={{ marginTop: 10 }}>
          {incidents.map((inc) => {
            const active = selected?.id === inc.id;
            return (
              <button
                key={inc.id}
                type="button"
                className={`chip ${active ? "chip-yellow" : ""}`}
                style={{ cursor: "pointer" }}
                onClick={() => onSelect(inc.id)}
              >
                {inc.matched_cue || inc.trigger_source} ·{" "}
                {new Date(inc.created_at).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </button>
            );
          })}
        </div>
      </section>

      {selected && (
        <>
          <section className="card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <span className="chip chip-yellow">
                <ShieldCheck size={14} /> {selected.status}
              </span>
              <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-soft)" }}>
                {selected.gps_trail[0]?.jurisdiction}
              </span>
            </div>

            <div className="stack">
              {selected.audio_file && (
                <audio controls src={`/api/media/${selected.audio_file}`} style={{ width: "100%" }} />
              )}

              {selected.video_file && (
                <video controls src={`/api/media/${selected.video_file}`} className="video-box" />
              )}

              <button
                className="btn btn-yellow"
                onClick={async () => setVerification(await api.verifyIncident(selected.id))}
              >
                <CheckCircle2 size={18} /> Verify SHA-256 Integrity
              </button>

              {verification && (
                <div
                  className="cue-card"
                  style={{
                    background: verification.verified ? "#dcfce7" : "#ffd6df",
                    fontWeight: 800,
                    fontSize: "0.85rem",
                  }}
                >
                  {verification.verified
                    ? "Verified: Files match original SHA-256 hashes."
                    : "Warning: Hash mismatch detected."}
                </div>
              )}

              <div className="hash-box">SHA-256: {selected.manifest_sha256}</div>

              {selected.transcript_cues.map((cue, idx) => (
                <div key={idx} className={`cue-card ${cue.is_non_consent_cue ? "flagged" : ""}`}>
                  <strong style={{ fontSize: "0.82rem" }}>
                    [{cue.timestamp_offset}] {cue.speaker}
                  </strong>
                  <div style={{ marginTop: 4, fontSize: "0.9rem" }}>"{cue.text}"</div>
                </div>
              ))}
            </div>
          </section>

          {selected.dispatched_messages.length > 0 && (
            <section className="card card-purple">
              <h2 className="section-title">
                <MessageSquare size={18} /> Sent Alert Messages
              </h2>
              <div className="stack" style={{ marginTop: 8 }}>
                {selected.dispatched_messages.map((msg, idx) => (
                  <div key={idx} className="cue-card">
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", fontWeight: 800 }}>
                      <span>{msg.recipient}</span>
                      <span>{msg.delivered ? "SENT" : "FAILED"}</span>
                    </div>
                    <div style={{ fontSize: "0.8rem", color: "var(--ink-soft)", marginTop: 4 }}>
                      {msg.body}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {selected.legal_packet && (
            <section className="card card-yellow">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <h2 className="section-title" style={{ margin: 0 }}>
                  <Scale size={18} /> Legal & Care Guide
                </h2>
                <button
                  className="btn btn-soft btn-sm"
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
                  <RefreshCw size={14} /> {refreshingLegal ? "..." : "Refresh"}
                </button>
              </div>

              <div className="stack">
                <div className="card" style={{ padding: 14 }}>
                  <strong style={{ fontSize: "0.88rem" }}>Recording Consent Law</strong>
                  <p className="hint-text" style={{ marginTop: 4, marginBottom: 0 }}>
                    {selected.legal_packet.recording_consent_rule}
                  </p>
                </div>

                <div className="card" style={{ padding: 14 }}>
                  <strong style={{ fontSize: "0.88rem", display: "flex", alignItems: "center", gap: 6 }}>
                    <Hospital size={15} /> Nearest SANE Hospitals
                  </strong>
                  <ul className="step-list" style={{ marginTop: 8, fontWeight: 500 }}>
                    {selected.legal_packet.sane_hospital_locations.map((loc, idx) => (
                      <li key={idx}>{loc}</li>
                    ))}
                  </ul>
                </div>

                <div className="card" style={{ padding: 14 }}>
                  <strong style={{ fontSize: "0.88rem", display: "flex", alignItems: "center", gap: 6 }}>
                    <PhoneCall size={15} /> 24/7 Hotlines
                  </strong>
                  <ul className="step-list" style={{ marginTop: 8, fontWeight: 500 }}>
                    {selected.legal_packet.crisis_hotlines.map((line, idx) => (
                      <li key={idx}>{line}</li>
                    ))}
                  </ul>
                </div>

                <div className="card" style={{ padding: 14 }}>
                  <strong style={{ fontSize: "0.88rem" }}>Next Steps</strong>
                  <ol className="step-list" style={{ marginTop: 8, fontWeight: 500 }}>
                    {selected.legal_packet.actionable_next_steps.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ol>
                </div>

                {selected.legal_packet.extracted_sources.length > 0 && (
                  <div className="chip-wrap">
                    {selected.legal_packet.extracted_sources.map((src, idx) => (
                      <a
                        key={idx}
                        href={src.url}
                        target="_blank"
                        rel="noreferrer"
                        className="chip"
                        style={{ textDecoration: "none" }}
                      >
                        {src.title} <ExternalLink size={12} />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
};
