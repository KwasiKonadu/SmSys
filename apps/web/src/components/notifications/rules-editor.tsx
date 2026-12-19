"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { AUDIENCE_LABELS, CATEGORY_LABELS, CHANNEL_LABELS, type Audience, type Catalogue, type CatalogueEvent, type Targets } from "./types";

const GUARDIANS = { ALL: "All guardians", PRIMARY: "Primary contacts", FINANCIAL: "Financially responsible", EDUCATIONAL: "Responsible for education" };

export function RulesEditor({ schoolId, catalogue, targets, canManage }: { schoolId: string; catalogue: Catalogue; targets: Targets; canManage: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      {catalogue.events.map((event) => <RuleCard key={event.type} schoolId={schoolId} event={event} channels={catalogue.channels} targets={targets} canManage={canManage} />)}
    </div>
  );
}

function RuleCard({ schoolId, event, channels, targets, canManage }: { schoolId: string; event: CatalogueEvent; channels: Catalogue["channels"]; targets: Targets; canManage: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const [rule, setRule] = useState(event.rule);
  const [saved, setSaved] = useState(false);
  const change = (next: Partial<typeof rule>) => { setSaved(false); setRule({ ...rule, ...next }); };
  const audience = (type: string) => rule.audiences.find((a) => a.type === type);
  const setAudience = (type: string, value: Audience | null) => change({ audiences: [...rule.audiences.filter((a) => a.type !== type), ...(value ? [value] : [])] });
  const id = event.type.replace(/\W/g, "-");
  const locked = !canManage || event.mandatory;

  return (
    <Section title={event.label} description={`${CATEGORY_LABELS[event.category]} · ${event.mandatory ? "Always sent; cannot be turned off" : "Off until your school turns it on"}`}
      actions={<Badge tone={event.rule.enabled ? "good" : "neutral"}>{event.rule.enabled ? "On" : "Off"}</Badge>}>
      <form className="flex flex-col gap-3 text-sm" aria-label={`Rule: ${event.label}`} onSubmit={async (e) => {
        e.preventDefault();
        if ((await run("save", `/schools/${schoolId}/notifications/rules/${event.type}`, { method: "PUT", json: rule })).ok) setSaved(true);
      }}>
        {error && <Alert tone="error">{Object.values(fields).join(" ") || error}</Alert>}
        {saved && <Alert tone="good">Rule saved.</Alert>}
        <fieldset disabled={locked} className="flex flex-col gap-3">
          {!event.mandatory && <label className="flex items-center gap-2"><input type="checkbox" checked={rule.enabled} onChange={(e) => change({ enabled: e.target.checked })} />Send this notification</label>}
          <fieldset className="flex flex-wrap gap-4">
            <legend className="mb-1 font-medium">Channels</legend>
            {channels.map((c) => (
              <label key={c.channel} className="flex items-center gap-2">
                <input type="checkbox" checked={rule.channels.includes(c.channel)} onChange={(e) => change({ channels: e.target.checked ? [...rule.channels, c.channel] : rule.channels.filter((x) => x !== c.channel) })} />
                {CHANNEL_LABELS[c.channel]}{!c.available && <span className="text-foreground/60">(not set up)</span>}
              </label>
            ))}
          </fieldset>
          {!event.mandatory && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-medium">Recipients</legend>
              {event.audiences.map((type) => {
                const chosen = audience(type);
                return (
                  <div key={type} className="flex flex-col gap-1">
                    <label className="flex items-center gap-2"><input type="checkbox" checked={!!chosen} onChange={(e) => setAudience(type, e.target.checked ? { type } : null)} />{AUDIENCE_LABELS[type]}</label>
                    {chosen && type === "GUARDIANS" && <div className="max-w-xs"><SelectField id={`${id}-guardians`} label="Which guardians" placeholder="All guardians" options={GUARDIANS} value={chosen.filter ?? ""} onChange={(e) => setAudience(type, { type, ...(e.target.value && { filter: e.target.value as Audience["filter"] }) })} /></div>}
                    {chosen && type === "ROLE" && <div className="max-w-xs"><SelectField id={`${id}-role`} label="Role" options={Object.fromEntries(targets.roles.map((r) => [r.id, r.name]))} value={chosen.roleId ?? ""} onChange={(e) => setAudience(type, { type, roleId: e.target.value || undefined })} /></div>}
                    {chosen && type === "GROUP" && <div className="max-w-xs"><SelectField id={`${id}-group`} label="Group" options={Object.fromEntries(targets.groups.map((g) => [g.id, g.name]))} value={chosen.groupId ?? ""} onChange={(e) => setAudience(type, { type, groupId: e.target.value || undefined })} /></div>}
                    {chosen && type === "USERS" && <MemberPicker members={targets.members} selected={chosen.userIds ?? []} onChange={(userIds) => setAudience(type, { type, userIds: userIds.length ? userIds : undefined })} />}
                  </div>
                );
              })}
            </fieldset>
          )}
          {!event.mandatory && (
            <div className="max-w-xs">
              <TextField id={`${id}-batch`} label="Hold email, SMS and push for up to (minutes)" hint="Leave empty to send at once." type="number" min={5} max={1440}
                value={rule.batchMinutes ?? ""} onChange={(e) => change({ batchMinutes: e.target.value ? Number(e.target.value) : null })} />
            </div>
          )}
        </fieldset>
        {!locked && <div><Button type="submit" disabled={busy !== null}>Save rule</Button></div>}
      </form>
    </Section>
  );
}

export function MemberPicker({ members, selected, onChange }: { members: Targets["members"]; selected: string[]; onChange: (ids: string[]) => void }) {
  return (
    <div className="max-h-40 overflow-y-auto rounded-md border border-foreground/15 p-2">
      {members.map((m) => (
        <label key={m.userId} className="flex items-center gap-2">
          <input type="checkbox" checked={selected.includes(m.userId)} onChange={(e) => onChange(e.target.checked ? [...selected, m.userId] : selected.filter((x) => x !== m.userId))} />
          {m.name}
        </label>
      ))}
    </div>
  );
}
