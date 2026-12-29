"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Popup } from "@/components/ui/popup";
import { Alert } from "@/components/ui/section";

export interface WorkflowVersion {
  id: string;
  version: number;
  levels: { position: number; name: string }[];
  activatedAt: string | null;
  createdAt: string;
  createdBy: string | null;
  requests: number;
}

export interface Workflow {
  active: WorkflowVersion | null;
  draft: WorkflowVersion | null;
  previous: WorkflowVersion[];
}

const MAX_LEVELS = 10;

/**
 * Levels are edited as a draft, saved, and then activated. The active version is never changed: saving a change
 * to it starts a new one.
 */
export function WorkflowEditor({ schoolId, workflow }: { schoolId: string; workflow: Workflow }) {
  const { run, busy, error, fields } = useMutation();
  const id = useId();
  const { active, draft } = workflow;
  const saved = (draft ?? active)?.levels.map((l) => l.name) ?? [""];
  // Each row keeps its own key, so that moving one carries its text and focus with it.
  const next = useRef(saved.length);
  const [levels, setLevels] = useState(() => saved.map((name, key) => ({ key, name })));
  const unsaved = JSON.stringify(levels.map((l) => l.name)) !== JSON.stringify(saved);
  const base = `/schools/${schoolId}/procurement/approval-workflow`;

  const move = (from: number, to: number) => {
    const copy = [...levels];
    copy.splice(to, 0, ...copy.splice(from, 1));
    setLevels(copy);
  };
  const fieldError = Object.values(fields)[0];

  return (
    <form
      noValidate
      aria-label="Approval levels"
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void run("save", `${base}/draft`, { method: "PUT", json: { levels: levels.map((l) => ({ name: l.name })), basedOn: draft?.id ?? null } });
      }}
    >
      {error && <Alert tone="error">{fieldError ?? error}</Alert>}
      <ol className="flex flex-col gap-2">
        {levels.map((level, i) => (
          <li key={level.key} className="flex flex-wrap items-end gap-2">
            <div className="flex min-w-56 flex-1 flex-col gap-1.5">
              <label htmlFor={`${id}-${level.key}`} className="text-xs font-medium text-muted-foreground">Level {i + 1} name</label>
              <input id={`${id}-${level.key}`} className="h-9 px-3 text-sm" value={level.name} onChange={(e) => setLevels(levels.map((l) => (l.key === level.key ? { ...l, name: e.target.value } : l)))} />
            </div>
            <Button type="button" variant="secondary" aria-label={`Move level ${i + 1} up`} disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp aria-hidden className="h-4 w-4" /></Button>
            <Button type="button" variant="secondary" aria-label={`Move level ${i + 1} down`} disabled={i === levels.length - 1} onClick={() => move(i, i + 1)}><ArrowDown aria-hidden className="h-4 w-4" /></Button>
            <Button type="button" variant="secondary" aria-label={`Remove level ${i + 1}`} disabled={levels.length === 1} onClick={() => setLevels(levels.filter((l) => l.key !== level.key))}><Trash2 aria-hidden className="h-4 w-4" /></Button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" disabled={levels.length >= MAX_LEVELS} onClick={() => setLevels([...levels, { key: next.current++, name: "" }])}>
          <Plus aria-hidden className="h-4 w-4" />Add level
        </Button>
        <Button type="submit" disabled={busy !== null || (!unsaved && !!(draft ?? active))}>{busy === "save" ? "Saving…" : "Save draft"}</Button>
        {draft && !unsaved && (
          <>
            <Popup
              trigger="Activate"
              title={`Activate version ${draft.version}?`}
              description="Requests submitted from now on follow these levels. Requests already submitted stay on the levels they were submitted under. An activated version cannot be edited."
            >
              {(close) => <Activate path={`${base}/draft/activate`} versionId={draft.id} done={close} />}
            </Popup>
            <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => run("discard", `${base}/draft?versionId=${draft.id}`, { method: "DELETE" })}>Discard draft</Button>
          </>
        )}
      </div>
      {draft && unsaved && <p className="text-xs text-muted-foreground">Save the draft before activating it.</p>}
    </form>
  );
}

function Activate({ path, versionId, done }: { path: string; versionId: string; done: () => void }) {
  const { run, busy, error } = useMutation();
  return (
    <>
      {error && <Alert tone="error">{error}</Alert>}
      <Button type="button" disabled={busy !== null} onClick={async () => (await run("activate", path, { json: { versionId } })).ok && done()}>Activate version</Button>
    </>
  );
}
