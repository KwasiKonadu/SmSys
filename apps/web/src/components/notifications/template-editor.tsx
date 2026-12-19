"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { CHANNEL_LABELS, type Catalogue, type Channel, type Template } from "./types";
import { Moment } from "@/components/moment";

export function TemplateEditor({ schoolId, catalogue, templates, canManage }: { schoolId: string; catalogue: Catalogue; templates: Template[]; canManage: boolean }) {
  const [eventType, setEventType] = useState("");
  const [channel, setChannel] = useState<Channel | "">("");
  const event = catalogue.events.find((e) => e.type === eventType);
  const existing = templates.find((t) => t.eventType === eventType && t.channel === channel);

  return (
    <div className="flex flex-col gap-6">
      <Section title="School templates" description="Where there is no active template, the built-in text is used.">
        {templates.length === 0 ? <p className="text-sm text-foreground/70">No templates yet.</p> : (
          <table aria-label="Templates" className="w-full text-left text-sm">
            <thead><tr><th className="py-2 font-medium">Name</th><th className="py-2 font-medium">Event</th><th className="py-2 font-medium">Channel</th><th className="py-2 font-medium">Version</th><th className="py-2 font-medium">State</th></tr></thead>
            <tbody className="divide-y divide-foreground/10">
              {templates.map((t) => (
                <tr key={t.id}>
                  <td className="py-2"><button type="button" className="underline" onClick={() => { setEventType(t.eventType); setChannel(t.channel); }}>{t.name}</button></td>
                  <td className="py-2">{catalogue.events.find((e) => e.type === t.eventType)?.label ?? t.eventType}</td>
                  <td className="py-2">{CHANNEL_LABELS[t.channel]}</td><td className="py-2">{t.version}</td><td className="py-2">{t.active ? "Active" : "Inactive"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title="Write a template">
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField id="template-event" label="Event" options={Object.fromEntries(catalogue.events.map((e) => [e.type, e.label]))} value={eventType} onChange={(e) => setEventType(e.target.value)} />
            <SelectField id="template-channel" label="Channel" options={CHANNEL_LABELS} value={channel} onChange={(e) => setChannel(e.target.value as Channel)} />
          </div>
          {event && channel && <Fields key={`${eventType}:${channel}:${existing?.version ?? 0}`} schoolId={schoolId} event={event} channel={channel} existing={existing} canManage={canManage} />}
        </div>
      </Section>
    </div>
  );
}

function Fields({ schoolId, event, channel, existing, canManage }: { schoolId: string; event: Catalogue["events"][number]; channel: Channel; existing?: Template; canManage: boolean }) {
  const { run, busy, error, problems, fields } = useMutation();
  const [form, setForm] = useState({
    name: existing?.name ?? `${event.label} (${CHANNEL_LABELS[channel]})`, subject: existing?.subject ?? event.defaults.subject, body: existing?.body ?? event.defaults.body, active: existing?.active ?? true,
  });
  const [preview, setPreview] = useState<{ subject: string; body: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const url = `/schools/${schoolId}/notifications/templates/${event.type}/${channel}`;

  return (
    <form className="flex flex-col gap-3" aria-label="Template" onSubmit={async (e) => {
      e.preventDefault();
      setSaved(false);
      if ((await run("save", url, { method: "PUT", json: form })).ok) setSaved(true);
    }}>
      {error && <Alert tone="error">{problems.length ? <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul> : error}</Alert>}
      {saved && <Alert tone="good">Template saved.</Alert>}
      <p className="text-sm text-foreground/70">You can use: {event.variables.map((v) => `{{${v}}}`).join(", ")}</p>
      <fieldset disabled={!canManage} className="flex flex-col gap-3">
        <TextField id="template-name" label="Template name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={fields.name} />
        <TextField id="template-subject" label={channel === "SMS" ? "Subject (not sent by SMS)" : "Subject or title"} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} error={fields.subject} />
        <TextAreaField id="template-body" label="Message" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} error={fields.body} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />Active</label>
      </fieldset>
      {preview && <div aria-label="Preview" role="region" className="rounded-md bg-foreground/5 p-3 text-sm"><p className="font-medium">{preview.subject}</p><p className="whitespace-pre-line">{preview.body}</p></div>}
      {canManage && (
        <div className="flex gap-2">
          <Button type="submit" disabled={busy !== null}>Save template</Button>
          <Button type="button" variant="secondary" disabled={busy !== null} onClick={async () => {
            const result = await run<{ subject: string; body: string }>("preview", `${url}/preview`, { json: form, refresh: false });
            setPreview(result.ok ? result.data : null);
          }}>Preview</Button>
        </div>
      )}
      {existing && existing.history.length > 1 && (
        <details className="text-sm">
          <summary>Earlier versions</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {existing.history.slice(1).map((v) => <li key={v.version}><span className="font-medium">Version {v.version}</span> · <Moment value={v.createdAt} /><p className="whitespace-pre-line">{v.body}</p></li>)}
          </ul>
        </details>
      )}
    </form>
  );
}
