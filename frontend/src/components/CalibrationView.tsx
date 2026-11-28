import React, { useState } from "react";
import { Check, MessageSquare, Plus, Sliders, Sparkles } from "lucide-react";
import { api } from "../api";
import type { CalibrationReport, NearMissLog, TriggerConfig } from "../types";

interface Props {
  config: TriggerConfig;
  nearMisses: NearMissLog[];
  onRefresh: () => Promise<void>;
}

const CONTEXT_OPTIONS = [
  { id: "evening_walk", label: "Evening Walk" },
  { id: "concert", label: "Concert" },
  { id: "party", label: "Party / Bar" },
  { id: "movie", label: "Movie" },
  { id: "workout", label: "Workout" },
  { id: "commute", label: "Transit" },
];

export const CalibrationView: React.FC<Props> = ({ config, nearMisses, onRefresh }) => {
  const [newPhrase, setNewPhrase] = useState("");
  const [newExclusion, setNewExclusion] = useState("");
  const [newContact, setNewContact] = useState("");
  const [report, setReport] = useState<CalibrationReport | null>(null);
  const [running, setRunning] = useState(false);

  const saveConfig = async (next: TriggerConfig) => {
    await api.updateConfig(next);
    await onRefresh();
  };

  const addPhrase = async () => {
    const clean = newPhrase.trim();
    if (!clean || config.custom_phrases.includes(clean)) return;
    setNewPhrase("");
    await saveConfig({ ...config, custom_phrases: [...config.custom_phrases, clean] });
  };

  const addExclusion = async () => {
    const clean = newExclusion.trim();
    if (!clean || config.excluded_phrases.includes(clean)) return;
    setNewExclusion("");
    await saveConfig({ ...config, excluded_phrases: [...config.excluded_phrases, clean] });
  };

  const addContact = async () => {
    const clean = newContact.trim();
    if (!clean || config.emergency_contacts.includes(clean)) return;
    setNewContact("");
    await saveConfig({
      ...config,
      emergency_contacts: [...config.emergency_contacts, clean],
    });
  };

  const runCalibration = async () => {
    setRunning(true);
    try {
      setReport(await api.analyzeCalibration());
    } finally {
      setRunning(false);
    }
  };

  const applyRecommendations = async () => {
    if (!report) return;
    await saveConfig({
      ...config,
      sensitivity: report.recommended_sensitivity,
      excluded_phrases: Array.from(
        new Set([...config.excluded_phrases, ...report.suggested_exclusions])
      ),
    });
  };

  return (
    <>
      <section className="card card-purple">
        <h2 className="section-title">
          <Sliders size={18} /> Safe-Words & Sensitivity
        </h2>

        <label style={{ display: "block", fontSize: "0.84rem", fontWeight: 800, marginBottom: 6 }}>
          Activity Context
        </label>
        <select
          className="select"
          style={{ marginBottom: 14 }}
          value={config.activity_context}
          onChange={(e) => saveConfig({ ...config, activity_context: e.target.value })}
        >
          {CONTEXT_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>

        <label style={{ display: "block", fontSize: "0.84rem", fontWeight: 800, marginBottom: 6 }}>
          Sensitivity: {Math.round(config.sensitivity * 100)}%
        </label>
        <input
          type="range"
          min={0.35}
          max={0.95}
          step={0.01}
          value={config.sensitivity}
          onChange={(e) => saveConfig({ ...config, sensitivity: parseFloat(e.target.value) })}
          style={{ width: "100%", accentColor: "#7d55ff", marginBottom: 16 }}
        />

        <label style={{ display: "block", fontSize: "0.84rem", fontWeight: 800, marginBottom: 6 }}>
          Custom Safe-Words
        </label>
        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <input
            className="input"
            placeholder="Add safe-word..."
            value={newPhrase}
            onChange={(e) => setNewPhrase(e.target.value)}
          />
          <button className="btn btn-yellow btn-sm" onClick={addPhrase}>
            <Plus size={16} /> Add
          </button>
        </div>
        <div className="chip-wrap" style={{ marginBottom: 16 }}>
          {config.custom_phrases.map((p) => (
            <span className="chip chip-yellow" key={p}>
              {p}
              <button
                type="button"
                onClick={() =>
                  saveConfig({
                    ...config,
                    custom_phrases: config.custom_phrases.filter((item) => item !== p),
                  })
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>

        <label style={{ display: "block", fontSize: "0.84rem", fontWeight: 800, marginBottom: 6 }}>
          Ignore Phrases
        </label>
        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <input
            className="input"
            placeholder="Add false-alarm phrase..."
            value={newExclusion}
            onChange={(e) => setNewExclusion(e.target.value)}
          />
          <button className="btn btn-soft btn-sm" onClick={addExclusion}>
            <Plus size={16} /> Add
          </button>
        </div>
        <div className="chip-wrap">
          {config.excluded_phrases.map((p) => (
            <span className="chip" key={p}>
              {p}
              <button
                type="button"
                onClick={() =>
                  saveConfig({
                    ...config,
                    excluded_phrases: config.excluded_phrases.filter((item) => item !== p),
                  })
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>
      </section>

      <section className="card">
        <h2 className="section-title">
          <MessageSquare size={18} /> High-Alert Contacts
        </h2>
        <p className="hint-text">Messaged immediately when High Alert triggers.</p>

        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <input
            className="input"
            placeholder="Name or phone..."
            value={newContact}
            onChange={(e) => setNewContact(e.target.value)}
          />
          <button className="btn btn-yellow btn-sm" onClick={addContact}>
            <Plus size={16} /> Add
          </button>
        </div>
        <div className="chip-wrap">
          {config.emergency_contacts.map((c) => (
            <span className="chip chip-yellow" key={c}>
              {c}
              <button
                type="button"
                onClick={() =>
                  saveConfig({
                    ...config,
                    emergency_contacts: config.emergency_contacts.filter((item) => item !== c),
                  })
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>
      </section>

      <section className="card card-yellow">
        <h2 className="section-title">
          <Sparkles size={18} /> Near-Miss Calibration
        </h2>
        <button className="btn btn-purple" onClick={runCalibration} disabled={running}>
          {running ? "Analyzing..." : "Run Gemini Calibration"}
        </button>

        {report && (
          <div className="card" style={{ marginTop: 12, padding: 14 }}>
            <div style={{ fontWeight: 800, fontSize: "0.9rem", marginBottom: 6 }}>
              Suggested Sensitivity: {Math.round(report.recommended_sensitivity * 100)}%
            </div>
            <p className="hint-text" style={{ marginBottom: 10 }}>{report.summary}</p>
            <button className="btn btn-yellow btn-sm" onClick={applyRecommendations}>
              <Check size={16} /> Apply
            </button>
          </div>
        )}

        <div className="stack" style={{ marginTop: 12 }}>
          {nearMisses.length === 0 ? (
            <div className="cue-card">No near-misses logged yet.</div>
          ) : (
            nearMisses
              .slice()
              .reverse()
              .map((nm) => (
                <div className="cue-card" key={nm.id}>
                  <div style={{ fontWeight: 700, fontSize: "0.86rem" }}>"{nm.transcript_snippet}"</div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginTop: 8,
                    }}
                  >
                    <span style={{ fontSize: "0.78rem", color: "var(--ink-soft)" }}>
                      {nm.activity_context} · {Math.round(nm.confidence * 100)}%
                    </span>
                    <select
                      className="select"
                      style={{ width: "auto", minHeight: 36, padding: "4px 10px", fontSize: "0.8rem" }}
                      value={nm.user_label}
                      onChange={(e) =>
                        api
                          .labelNearMiss(
                            nm.id,
                            e.target.value as "false_alarm" | "valid_test" | "unreviewed"
                          )
                          .then(onRefresh)
                      }
                    >
                      <option value="false_alarm">False Alarm</option>
                      <option value="valid_test">Valid Test</option>
                      <option value="unreviewed">Unreviewed</option>
                    </select>
                  </div>
                </div>
              ))
          )}
        </div>
      </section>
    </>
  );
};
