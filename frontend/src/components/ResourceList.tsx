import React from "react";
import { ExternalLink, Hospital, LifeBuoy, Phone, Scale, Shield } from "lucide-react";
import type { LocalResource } from "../types";

const KIND: Record<LocalResource["kind"], { label: string; icon: React.ReactNode }> = {
  crisis_line: { label: "24/7 line", icon: <LifeBuoy size={16} /> },
  treatment_centre: { label: "Treatment centre", icon: <Hospital size={16} /> },
  support_centre: { label: "Support centre", icon: <LifeBuoy size={16} /> },
  police: { label: "Police / victim services", icon: <Shield size={16} /> },
  legal_aid: { label: "Legal help", icon: <Scale size={16} /> },
  other: { label: "Resource", icon: <LifeBuoy size={16} /> },
};

const ORDER: LocalResource["kind"][] = ["crisis_line", "support_centre", "treatment_centre", "legal_aid", "police", "other"];

export const ResourceList: React.FC<{ resources: LocalResource[]; limit?: number }> = ({ resources, limit }) => {
  const sorted = [...resources].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const shown = limit ? sorted.slice(0, limit) : sorted;
  return (
    <div className="res-list">
      {shown.map((r, i) => {
        const k = KIND[r.kind] ?? KIND.other;
        const tel = r.phone.replace(/[^\d+]/g, "");
        return (
          <div className="res-item" key={`${r.name}-${i}`}>
            <span className="res-icon" aria-hidden="true">{k.icon}</span>
            <div className="res-main">
              <span className="res-kind">{k.label}</span>
              <span className="res-name">{r.name}</span>
              {r.address && <span className="res-addr">{r.address}</span>}
            </div>
            <div className="res-actions">
              {tel && (
                <a className="res-call" href={`tel:${tel}`} aria-label={`Call ${r.name}, ${r.phone}`}>
                  <Phone size={14} /> {r.phone}
                </a>
              )}
              {r.url && (
                <a className="res-link" href={r.url} target="_blank" rel="noreferrer" aria-label={`Open ${r.name} website`}>
                  <ExternalLink size={14} />
                </a>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
