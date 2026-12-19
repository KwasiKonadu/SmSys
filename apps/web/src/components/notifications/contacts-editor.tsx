"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import { CHANNEL_LABELS, SOURCE_LABELS, type Contact, type PreferenceChange } from "./types";
import { Moment } from "@/components/moment";

export function ContactsEditor({ schoolId, contacts }: { schoolId: string; contacts: Contact[] }) {
  return (
    <ul aria-label="Contacts" className="divide-y divide-foreground/10 rounded-lg border border-foreground/15">
      {contacts.map((c) => <ContactRow key={c.id} schoolId={schoolId} contact={c} />)}
    </ul>
  );
}

function ContactRow({ schoolId, contact }: { schoolId: string; contact: Contact }) {
  const { run, busy, error } = useMutation();
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const [history, setHistory] = useState<PreferenceChange[] | null>(null);
  const url = `/schools/${schoolId}/notifications/contacts/${contact.subjectType}/${contact.id}`;

  async function set(channel: "EMAIL" | "SMS", allowed: boolean) {
    const result = await run(channel, url, { method: "PUT", json: { channel, allowed, ...(note.trim() && { note: note.trim() }), ...(consent && { confirmConsent: true }) } });
    if (result.ok) { setNote(""); setConsent(false); setHistory(null); }
  }

  return (
    <li className="flex flex-col gap-2 px-4 py-3 text-sm" aria-label={contact.name}>
      <p><span className="font-medium">{contact.name}</span> <span className="text-foreground/70">{contact.roles.join(" · ")}</span></p>
      {error && <Alert tone="error">{error}</Alert>}
      {(["EMAIL", "SMS"] as const).map((channel) => {
        const state = contact.channels[channel];
        return (
          <div key={channel} className="flex flex-wrap items-center justify-between gap-2">
            <p>
              {CHANNEL_LABELS[channel]}: {state.address ?? "none on file"} — <span className="font-medium">{state.allowed ? "may be sent" : "opted out"}</span>
              {!state.allowed && state.source && <span className="text-foreground/70"> ({SOURCE_LABELS[state.source]}{state.updatedAt && <>, <Moment value={state.updatedAt} /></>})</span>}
            </p>
            <Button variant="secondary" disabled={busy !== null} onClick={() => set(channel, !state.allowed)}>
              {state.allowed ? `Stop ${CHANNEL_LABELS[channel]}` : `Allow ${CHANNEL_LABELS[channel]} again`}
            </Button>
          </div>
        );
      })}
      <TextField id={`note-${contact.id}`} label="Note (how they told you)" value={note} onChange={(e) => setNote(e.target.value)} />
      {Object.values(contact.channels).some((c) => !c.allowed && c.source !== "ADMINISTRATOR") && (
        <label className="flex items-center gap-2"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />They asked to receive messages again</label>
      )}
      <div>
        <button type="button" className="underline" onClick={async () => {
          const result = await api<{ items: PreferenceChange[] }>(`${url}/history`);
          if (result.ok) setHistory(result.data.items);
        }}>Show history</button>
      </div>
      {history && (history.length === 0 ? <p className="text-foreground/70">No changes recorded.</p> : (
        <ol aria-label="Preference history" className="text-foreground/70">
          {history.map((h, i) => <li key={i}><Moment value={h.at} /> · {CHANNEL_LABELS[h.channel]} {h.allowed ? "allowed" : "stopped"} · {SOURCE_LABELS[h.source]}{h.actor && ` by ${h.actor}`}{h.note && ` — ${h.note}`}</li>)}
        </ol>
      ))}
    </li>
  );
}
