"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { COUNTS_AS, countsTone, dateOnly, WEEKDAYS } from "@/lib/labels";
import type { AttendanceSettingsView } from "@/lib/types";

/** How this school takes attendance. Changes apply to new marks only; attendance already recorded keeps what it was marked with. */
export function AttendanceSettingsPanel({ schoolId, settings, canManage }: { schoolId: string; settings: AttendanceSettingsView; canManage: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const base = `/schools/${schoolId}/attendance`;
  const [status, setStatus] = useState({ name: "", description: "", countsAs: "" });
  const [session, setSession] = useState("");
  const [closure, setClosure] = useState({ date: "", reason: "" });
  return (
    <div className="flex flex-col gap-6">
      {error && <Alert tone="error">{error}</Alert>}

      <Section title="Mode" description="Daily attendance has one register per class and day. Session attendance has one per class, day and session.">
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone="info">{settings.mode === "DAILY" ? "Daily" : "By session"}</Badge>
          {canManage && (
            <Button variant="secondary" disabled={busy !== null} onClick={() => run("mode", `${base}/settings`, { method: "PATCH", json: { mode: settings.mode === "DAILY" ? "SESSION" : "DAILY" } })}>
              {settings.mode === "DAILY" ? "Switch to session attendance" : "Switch to daily attendance"}
            </Button>
          )}
        </div>
        <p className="mt-3 text-sm text-foreground/70">School days: {settings.workingDays.map((d) => WEEKDAYS[d - 1]).join(", ")}. Change them in school settings.</p>
      </Section>

      <Section title="Statuses" description="What a student can be marked as, and whether it counts as present, as absent, or not at all in percentages.">
        <ul aria-label="Attendance statuses" className="divide-y divide-foreground/10 rounded-md border border-foreground/15">
          {settings.statuses.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span><span className="font-medium">{s.name}</span>{s.description && <span className="text-foreground/70"> — {s.description}</span>}</span>
              <span className="flex items-center gap-2">
                <Badge tone={countsTone(s.countsAs)}>{COUNTS_AS[s.countsAs]}</Badge>
                <Badge tone={s.active ? "good" : "neutral"}>{s.active ? "In use" : "Switched off"}</Badge>
                {canManage && <Button variant="secondary" aria-label={`${s.active ? "Switch off" : "Switch on"} ${s.name}`} disabled={busy !== null} onClick={() => run("status", `${base}/statuses/${s.id}`, { method: "PATCH", json: { active: !s.active } })}>{s.active ? "Switch off" : "Switch on"}</Button>}
              </span>
            </li>
          ))}
        </ul>
        {canManage && (
          <form noValidate aria-label="Add status" className="mt-3 grid gap-3 sm:grid-cols-3" onSubmit={async (e) => { e.preventDefault(); const r = await run("add-status", `${base}/statuses`, { json: { name: status.name, description: status.description || undefined, countsAs: status.countsAs } }); if (r.ok) setStatus({ name: "", description: "", countsAs: "" }); }}>
            <TextField id="status-name" label="New status" value={status.name} onChange={(e) => setStatus({ ...status, name: e.target.value })} error={fields.name} />
            <TextField id="status-description" label="Description" value={status.description} onChange={(e) => setStatus({ ...status, description: e.target.value })} error={fields.description} />
            <SelectField id="status-counts" label="Counts as" value={status.countsAs} onChange={(e) => setStatus({ ...status, countsAs: e.target.value })} error={fields.countsAs} options={COUNTS_AS} />
            <div className="sm:col-span-3"><Button type="submit" disabled={busy !== null || !status.name.trim() || !status.countsAs}>Add status</Button></div>
          </form>
        )}
      </Section>

      <Section title="Sessions" description="Named parts of the day, such as Morning and Afternoon. Used when attendance is taken by session.">
        {settings.sessions.length === 0 ? <p className="text-sm text-foreground/70">No sessions yet.</p> : (
          <ul aria-label="Attendance sessions" className="divide-y divide-foreground/10 rounded-md border border-foreground/15">
            {settings.sessions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>{s.name}</span>
                <span className="flex items-center gap-2">
                  <Badge tone={s.active ? "good" : "neutral"}>{s.active ? "In use" : "Switched off"}</Badge>
                  {canManage && <Button variant="secondary" aria-label={`${s.active ? "Switch off" : "Switch on"} session ${s.name}`} disabled={busy !== null} onClick={() => run("session", `${base}/sessions/${s.id}`, { method: "PATCH", json: { active: !s.active } })}>{s.active ? "Switch off" : "Switch on"}</Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
        {canManage && (
          <form noValidate aria-label="Add session" className="mt-3 flex items-end gap-2" onSubmit={async (e) => { e.preventDefault(); const r = await run("add-session", `${base}/sessions`, { json: { name: session } }); if (r.ok) setSession(""); }}>
            <TextField id="session-name" label="New session" value={session} onChange={(e) => setSession(e.target.value)} error={fields.name} />
            <Button type="submit" disabled={busy !== null || !session.trim()}>Add session</Button>
          </form>
        )}
      </Section>

      <Section title="Days without school" description="Holidays and other days no register can be opened for. Working days come from school settings.">
        {settings.closures.length === 0 ? <p className="text-sm text-foreground/70">No days recorded.</p> : (
          <ul aria-label="Closed days" className="divide-y divide-foreground/10 rounded-md border border-foreground/15">
            {settings.closures.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>{dateOnly(c.date)} — {c.reason}</span>
                {canManage && <Button variant="secondary" aria-label={`Remove ${c.reason} on ${c.date}`} disabled={busy !== null} onClick={() => run("closure", `${base}/closures/${c.id}`, { method: "DELETE" })}>Remove</Button>}
              </li>
            ))}
          </ul>
        )}
        {canManage && (
          <form noValidate aria-label="Add closed day" className="mt-3 flex flex-wrap items-end gap-2" onSubmit={async (e) => { e.preventDefault(); const r = await run("add-closure", `${base}/closures`, { json: closure }); if (r.ok) setClosure({ date: "", reason: "" }); }}>
            <TextField id="closure-date" label="Date" type="date" value={closure.date} onChange={(e) => setClosure({ ...closure, date: e.target.value })} error={fields.date} />
            <TextField id="closure-reason" label="Reason" value={closure.reason} onChange={(e) => setClosure({ ...closure, reason: e.target.value })} error={fields.reason} />
            <Button type="submit" disabled={busy !== null || !closure.date || !closure.reason.trim()}>Add day</Button>
          </form>
        )}
      </Section>
    </div>
  );
}
