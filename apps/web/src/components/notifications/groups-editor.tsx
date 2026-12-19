"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { MemberPicker } from "./rules-editor";
import type { Targets } from "./types";

export function GroupsEditor({ schoolId, targets }: { schoolId: string; targets: Targets }) {
  const { run, busy, error, fields } = useMutation();
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [userIds, setUserIds] = useState<string[]>([]);
  const base = `/schools/${schoolId}/notifications/groups`;
  const reset = () => { setEditing(null); setName(""); setUserIds([]); };

  return (
    <Section title="Recipient groups" description="Named sets of members that rules can send to.">
      <div className="flex flex-col gap-3 text-sm">
        {error && <Alert tone="error">{error}</Alert>}
        <ul aria-label="Recipient groups" className="divide-y divide-foreground/10">
          {targets.groups.map((g) => (
            <li key={g.id} className="flex items-center justify-between gap-3 py-2">
              <span>{g.name} · {g.userIds.length} member(s)</span>
              <span className="flex gap-2">
                <Button variant="secondary" onClick={() => { setEditing(g.id); setName(g.name); setUserIds(g.userIds); }}>Edit</Button>
                <Button variant="secondary" disabled={busy !== null} onClick={() => run(g.id, `${base}/${g.id}`, { method: "DELETE" })}>Remove</Button>
              </span>
            </li>
          ))}
        </ul>
        <form className="flex flex-col gap-2" onSubmit={async (e) => {
          e.preventDefault();
          if ((await run("group", editing ? `${base}/${editing}` : base, { method: editing ? "PATCH" : "POST", json: { name, userIds } })).ok) reset();
        }}>
          <TextField id="group-name" label="Group name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name ?? fields.userIds} />
          <MemberPicker members={targets.members} selected={userIds} onChange={setUserIds} />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy !== null}>{editing ? "Save group" : "Add group"}</Button>
            {editing && <Button type="button" variant="secondary" onClick={reset}>Cancel</Button>}
          </div>
        </form>
      </div>
    </Section>
  );
}
