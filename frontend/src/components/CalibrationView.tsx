import React, { useState } from "react";
import { Check, Plus, Sparkles, X } from "lucide-react";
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

  const sensPct = Math.round(config.sensitivity * 100);
  // Phrases that now score at or above sensitivity would record automatically; nothing to review.
  const pending = nearMisses.filter((nm) => nm.confidence < config.sensitivity);
  const resolved = nearMisses.length - pending.length;
  const sensFill = ((config.sensitivity - 0.35) / (0.95 - 0.35)) * 100;

  const RemoveBtn = ({ label, onClick }: { label: string; onClick: () => void }) => (
    <button type="button" className="chip-remove" aria-label={`Remove ${label}`} onClick={onClick}>
      <X size={12} strokeWidth={2.25} />
    </button>
  );

  return (
    <>
      <h2 className="view-title">Settings</h2>

      <section className="card" aria-labelledby="trigger-title">
        <h3 className="card-title" id="trigger-title" style={{ marginBottom: 14 }}>
          Triggers
        </h3>

        <div className="field">
          <label className="field-label" htmlFor="ctx-select">Where you are</label>
          <select
            id="ctx-select"
            className="select"
            value={config.activity_context}
            onChange={(e) => saveConfig({ ...config, activity_context: e.target.value })}
          >
            {CONTEXT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="sens-range">
            Sensitivity <span className="field-value">{sensPct}%</span>
          </label>
          <input
            id="sens-range"
            className="range"
            type="range"
            min={0.35}
            max={0.95}
            step={0.01}
            value={config.sensitivity}
            onChange={(e) => saveConfig({ ...config, sensitivity: parseFloat(e.target.value) })}
            style={{ ["--fill" as string]: `${sensFill}%` }}
          />
          <div className="range-scale" aria-hidden="true">
            <span>Fewer false alarms</span>
            <span>Catch more</span>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="phrase-input">Your safe-words</label>
          <p className="field-help">
            A safe-word is a normal-sounding phrase only you know, like “bunny hop”. Say it out loud and Grabbit starts
            recording quietly, without anyone around you realising. Grabbit also listens for calls for help like “help
            me” or “stop it” on its own, so you don't need to add those.
          </p>
          <form
            className="inline-form"
            style={{ marginBottom: 10 }}
            onSubmit={(e) => {
              e.preventDefault();
              addPhrase();
            }}
          >
            <input
              id="phrase-input"
              className="input"
              placeholder="Add a safe-word…"
              value={newPhrase}
              onChange={(e) => setNewPhrase(e.target.value)}
            />
            <button type="submit" className="btn btn-primary btn-sm">
              <Plus size={16} /> Add
            </button>
          </form>
          <div className="chip-wrap">
            {config.custom_phrases.map((p) => (
              <span className="chip chip--orchid" key={p}>
                {p}
                <RemoveBtn
                  label={p}
                  onClick={() =>
                    saveConfig({
                      ...config,
                      custom_phrases: config.custom_phrases.filter((item) => item !== p),
                    })
                  }
                />
              </span>
            ))}
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="exclusion-input">Never trigger on</label>
          <form
            className="inline-form"
            style={{ marginBottom: 10 }}
            onSubmit={(e) => {
              e.preventDefault();
              addExclusion();
            }}
          >
            <input
              id="exclusion-input"
              className="input"
              placeholder="e.g. stop the song"
              value={newExclusion}
              onChange={(e) => setNewExclusion(e.target.value)}
            />
            <button type="submit" className="btn btn-secondary btn-sm">
              <Plus size={16} /> Add
            </button>
          </form>
          <div className="chip-wrap">
            {config.excluded_phrases.map((p) => (
              <span className="chip" key={p}>
                {p}
                <RemoveBtn
                  label={p}
                  onClick={() =>
                    saveConfig({
                      ...config,
                      excluded_phrases: config.excluded_phrases.filter((item) => item !== p),
                    })
                  }
                />
              </span>
            ))}
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="contacts-title">
        <h3 className="card-title" id="contacts-title" style={{ marginBottom: 4 }}>Trusted contacts</h3>
        <p className="hint-text" style={{ marginBottom: 12 }}>Texted your location when an alert starts.</p>

        <form
          className="inline-form"
          style={{ marginBottom: 10 }}
          onSubmit={(e) => {
            e.preventDefault();
            addContact();
          }}
        >
          <label htmlFor="contact-input" className="sr-only">Contact name or phone</label>
          <input
            id="contact-input"
            className="input"
            placeholder="Name or phone number…"
            value={newContact}
            onChange={(e) => setNewContact(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-sm">
            <Plus size={16} /> Add
          </button>
        </form>
        <div className="chip-wrap">
          {config.emergency_contacts.map((c) => (
            <span className="chip" key={c}>
              {c}
              <RemoveBtn
                label={c}
                onClick={() =>
                  saveConfig({
                    ...config,
                    emergency_contacts: config.emergency_contacts.filter((item) => item !== c),
                  })
                }
              />
            </span>
          ))}
        </div>
      </section>

      <section className="card control-list" style={{ padding: "0 16px" }} aria-label="Privacy">
        <div className="control-row">
          <div className="control-text">
            <span className="control-label" id="ctl-gemini">Gemini AI review</span>
            <span className="control-hint">
              {config.gemini_review_consent
                ? "Recordings are sent to Gemini to transcribe and flag non-consent"
                : "Off. Recordings aren't sent anywhere for analysis"}
            </span>
          </div>
          <button
            className="switch"
            role="switch"
            aria-checked={!!config.gemini_review_consent}
            aria-labelledby="ctl-gemini"
            onClick={() => saveConfig({ ...config, gemini_review_consent: !config.gemini_review_consent })}
          />
        </div>
      </section>

      <section className="card" aria-labelledby="nm-title">
        <div className="card-head">
          <h3 className="card-title" id="nm-title">Almost-triggers</h3>
          <span className="tag mono">{pending.length}</span>
        </div>
        <button className="btn btn-primary" onClick={runCalibration} disabled={running}>
          <Sparkles size={16} strokeWidth={1.75} /> {running ? "Tuning…" : "Auto-tune with Gemini"}
        </button>

        {report && (
          <div className="eval eval--near" style={{ marginTop: 12 }}>
            <span>
              Suggested <strong className="mono">{Math.round(report.recommended_sensitivity * 100)}%</strong>
            </span>
            <button className="btn btn-primary btn-sm" style={{ marginLeft: "auto" }} onClick={applyRecommendations}>
              <Check size={15} /> Apply
            </button>
          </div>
        )}

        <p className="hint-text" style={{ margin: "12px 0 10px", fontSize: "0.8rem" }}>
          Things it heard that scored below your sensitivity, so it didn't record. Mark each one: <strong>Was real</strong> lowers
          the bar so it triggers next time; <strong>Not a threat</strong> helps it ignore similar everyday phrases.
        </p>

        <div className="row-list">
          {pending.length === 0 ? (
            <div className="row-item" style={{ justifyContent: "center", color: "var(--ink-3)", fontSize: "0.84rem", cursor: "default" }}>
              Nothing yet.
            </div>
          ) : (
            pending
              .slice()
              .reverse()
              .map((nm) => {
                const pct = Math.round(nm.confidence * 100);
                const label = (v: "false_alarm" | "valid_test" | "unreviewed") =>
                  api.labelNearMiss(nm.id, nm.user_label === v ? "unreviewed" : v).then(onRefresh);
                return (
                  <div className="nm-row" key={nm.id}>
                    <div className="nm-top">
                      <span className="nm-text">“{nm.transcript_snippet}”</span>
                      <span className="nm-score" title="How strongly it sounded like distress">
                        <span className="nm-bar"><span style={{ width: `${pct}%` }} /></span>
                        <span className="mono">{pct}%</span>
                      </span>
                    </div>
                    <div className="nm-actions">
                      <button
                        className="nm-btn"
                        aria-pressed={nm.user_label === "valid_test"}
                        data-kind="real"
                        onClick={() => label("valid_test")}
                      >
                        Was real
                      </button>
                      <button
                        className="nm-btn"
                        aria-pressed={nm.user_label === "false_alarm"}
                        onClick={() => label("false_alarm")}
                      >
                        Not a threat
                      </button>
                      <span className="nm-ctx">{nm.activity_context.replace(/_/g, " ")}</span>
                    </div>
                  </div>
                );
              })
          )}
        </div>
        {resolved > 0 && (
          <p className="hint-text" style={{ marginTop: 10, fontSize: "0.78rem", color: "var(--ink-3)" }}>
            {resolved} earlier {resolved === 1 ? "phrase was" : "phrases were"} removed from this list because Grabbit now records{" "}
            {resolved === 1 ? "it" : "them"} automatically.
          </p>
        )}
      </section>
    </>
  );
};
