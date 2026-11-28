import { useState } from "react";
import { ChevronLeft, Plus, X } from "lucide-react";
import { api } from "../api";
import type { TriggerConfig } from "../types";

interface Props {
  config: TriggerConfig;
  onRefresh: () => Promise<void>;
  onBack: () => void;
}

export function TrustedContactsView({ config, onRefresh, onBack }: Props) {
  const [contact, setContact] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const entry = contact.trim();
  const contacts = config.emergency_contacts;
  const alreadySaved = contacts.includes(entry);

  const saveContacts = async (next: string[], clearInput = false) => {
    setSaving(true);
    setError("");
    try {
      await api.updateConfig({ ...config, emergency_contacts: next });
      if (clearInput) setContact("");
      await onRefresh();
    } catch {
      setError("Couldn’t save your trusted contacts. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="view" aria-labelledby="contacts-title">
      <button type="button" className="back-btn" onClick={onBack}>
        <ChevronLeft size={18} aria-hidden="true" /> Home
      </button>
      <h2 className="view-title" id="contacts-title">Trusted contacts</h2>
      <div className="card stack">
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!saving && entry && !alreadySaved) void saveContacts([...contacts, entry], true);
          }}
        >
          <label htmlFor="contact-input" className="field-label">Name or phone number</label>
          <div className="inline-form">
            <input id="contact-input" className="input" value={contact} onChange={(event) => setContact(event.target.value)} />
            <button type="submit" className="btn btn-primary btn-sm" disabled={saving || !entry || alreadySaved}>
              <Plus size={16} aria-hidden="true" /> Add
            </button>
          </div>
        </form>
        {alreadySaved && <p className="hint-text">This contact is already saved.</p>}
        {error && <p className="hint-text" role="alert">{error}</p>}
        {contacts.length > 0 && (
          <div className="chip-wrap">
            {contacts.map((saved) => (
              <span className="chip" key={saved}>
                {saved}
                <button
                  type="button"
                  className="chip-remove"
                  aria-label={`Remove ${saved}`}
                  disabled={saving}
                  onClick={() => void saveContacts(contacts.filter((item) => item !== saved))}
                >
                  <X size={12} strokeWidth={2.25} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
