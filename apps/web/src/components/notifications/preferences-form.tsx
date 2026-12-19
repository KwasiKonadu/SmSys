"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { CATEGORY_LABELS, CHANNEL_LABELS, type Preferences } from "./types";

export function PreferencesForm({ schoolId, data }: { schoolId: string; data: Preferences }) {
  const { run, busy, error } = useMutation();
  const [saved, setSaved] = useState(false);
  const stored = (category: string, channel: string) => data.preferences.find((p) => p.category === category && p.channel === channel)?.enabled ?? true;
  const [values, setValues] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(data.categories.flatMap((c) => data.channels.map((ch) => [`${c}:${ch.channel}`, stored(c, ch.channel)]))),
  );

  async function save() {
    setSaved(false);
    const preferences = Object.entries(values).map(([key, enabled]) => {
      const [category, channel] = key.split(":");
      return { category, channel, enabled };
    });
    if ((await run("save", "/me/notifications/preferences", { method: "PUT", json: { schoolId, preferences } })).ok) setSaved(true);
  }

  return (
    <Section title="What you receive" description="Important notices about your account and school are always sent.">
      <div className="flex flex-col gap-3">
        {error && <Alert tone="error">{error}</Alert>}
        {saved && <Alert tone="good">Preferences saved.</Alert>}
        {data.contactOptOuts.map((c) => <Alert key={c} tone="warn">{CHANNEL_LABELS[c]} to your address is stopped by {c === "SMS" ? "a STOP reply (reply START to undo it)" : "an opt-out (ask the school to undo it)"}, whatever you choose below.</Alert>)}
        <table aria-label="Preferences" className="w-full text-left text-sm">
          <thead>
            <tr>
              <th className="py-2 font-medium">About</th>
              {data.channels.map((c) => <th key={c.channel} className="py-2 font-medium">{CHANNEL_LABELS[c.channel]}{!c.available && <span className="block text-xs text-foreground/60">not set up</span>}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-foreground/10">
            {data.categories.map((category) => (
              <tr key={category}>
                <th scope="row" className="py-2 font-normal">{CATEGORY_LABELS[category] ?? category}</th>
                {data.channels.map((c) => {
                  const key = `${category}:${c.channel}`;
                  return (
                    <td key={key} className="py-2">
                      <input type="checkbox" aria-label={`${CATEGORY_LABELS[category] ?? category} by ${CHANNEL_LABELS[c.channel]}`} checked={values[key]} onChange={(e) => { setSaved(false); setValues({ ...values, [key]: e.target.checked }); }} />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div><Button disabled={busy !== null} onClick={save}>Save preferences</Button></div>
      </div>
    </Section>
  );
}
