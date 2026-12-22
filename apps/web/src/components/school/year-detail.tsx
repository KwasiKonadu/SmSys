"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { dateOnly, YEAR_STATUS, yearTone } from "@/lib/labels";
import type { AcademicPeriod, AcademicYear } from "@/lib/types";
import { PeriodTimeline } from "./period-timeline";
import { useMutation } from "./use-mutation";

/** What can be done to a year in each state: the API's action, its button, and whether to ask first. */
const ACTIONS: Record<string, { action: string; label: string; confirm?: string; secondary?: boolean }[]> = {
  DRAFT: [
    { action: "activate", label: "Activate" },
    { action: "schedule", label: "Mark as upcoming", secondary: true },
  ],
  UPCOMING: [
    { action: "activate", label: "Activate" },
    { action: "unschedule", label: "Back to draft", secondary: true },
  ],
  ACTIVE: [
    {
      action: "complete",
      label: "Complete year",
      confirm: "Completing the year keeps it as history: its dates, periods and class groups can no longer be changed.",
    },
  ],
  COMPLETED: [{ action: "archive", label: "Archive", confirm: "Archived years are kept but tucked away. They can be restored." }],
  ARCHIVED: [{ action: "restore", label: "Restore", secondary: true }],
};

export function YearDetail({
  schoolId,
  year,
  usesPeriods,
  canManage,
}: {
  schoolId: string;
  year: AcademicYear;
  usesPeriods: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const base = `/schools/${schoolId}`;
  const lifecycle = useMutation();
  const edit = useMutation();
  const [name, setName] = useState(year.name);
  const [startDate, setStartDate] = useState(year.startDate);
  const [endDate, setEndDate] = useState(year.endDate);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const editable = canManage && !year.locked;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaved(false);
    const result = await edit.run<AcademicYear>("save", `${base}/academic-years/${year.id}`, {
      method: "PATCH",
      json: { name, startDate, endDate, expectedUpdatedAt: year.updatedAt },
    });
    if (result.ok) {
      setName(result.data.name);
      setStartDate(result.data.startDate);
      setEndDate(result.data.endDate);
      setSaved(true);
    }
  }

  async function remove() {
    const result = await lifecycle.run("delete", `${base}/academic-years/${year.id}`, { method: "DELETE", refresh: false });
    if (result.ok) router.push(`${base}/academic-years`);
    return result;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="page-title">{year.name}</h1>
        <Badge tone={yearTone(year.status)}>{YEAR_STATUS[year.status]}</Badge>
      </div>

      {year.locked && (
        <Alert tone="info">
          This year is {YEAR_STATUS[year.status].toLowerCase()} and is kept as it was. Its dates, periods and class groups cannot be changed.
          {year.status === "ARCHIVED" && " Restore it first if a correction is needed."}
        </Alert>
      )}

      {canManage && (
        <Section title="Status">
          <div className="flex flex-col gap-3">
            {lifecycle.error && <Alert tone="error">{lifecycle.error}</Alert>}
            {confirming && (
              <Alert tone="warn">
                <p>{ACTIONS[year.status].find((a) => a.action === confirming)?.confirm ?? "This year has nothing attached, so it will be removed for good."}</p>
                <div className="mt-2 flex gap-2">
                  <Button
                    disabled={lifecycle.busy !== null}
                    onClick={async () => {
                      const done =
                        confirming === "delete"
                          ? await remove()
                          : await lifecycle.run(confirming, `${base}/academic-years/${year.id}/${confirming}`, { json: { expectedUpdatedAt: year.updatedAt } });
                      if (done?.ok !== false) setConfirming(null);
                    }}
                  >
                    {lifecycle.busy ? "Working…" : "Yes, continue"}
                  </Button>
                  <Button variant="secondary" onClick={() => setConfirming(null)}>
                    Cancel
                  </Button>
                </div>
              </Alert>
            )}
            <div className="flex flex-wrap gap-2">
              {ACTIONS[year.status].map((a) => (
                <Button
                  key={a.action}
                  variant={a.secondary ? "secondary" : "primary"}
                  disabled={lifecycle.busy !== null}
                  onClick={() => (a.confirm ? setConfirming(a.action) : lifecycle.run(a.action, `${base}/academic-years/${year.id}/${a.action}`, { json: { expectedUpdatedAt: year.updatedAt } }))}
                >
                  {lifecycle.busy === a.action ? "Working…" : a.label}
                </Button>
              ))}
              {year.status === "DRAFT" && (
                <Button variant="secondary" disabled={lifecycle.busy !== null} onClick={() => setConfirming("delete")}>
                  Delete
                </Button>
              )}
            </div>
          </div>
        </Section>
      )}

      <Section title="Name and dates">
        <form onSubmit={save} className="flex flex-col gap-4" noValidate aria-label="Academic year details">
          {edit.error && <Alert tone="error">{edit.error}</Alert>}
          {saved && <Alert tone="good">Saved.</Alert>}
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField id="name" label="Name" value={name} onChange={(e) => setName(e.target.value)} error={edit.fields.name} disabled={!editable} />
            <TextField id="startDate" label="Starts" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} error={edit.fields.startDate} disabled={!editable} />
            <TextField id="endDate" label="Ends" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} error={edit.fields.endDate} disabled={!editable} />
          </div>
          {editable && (
            <div>
              <Button type="submit" disabled={edit.busy !== null}>
                {edit.busy ? "Saving…" : "Save changes"}
              </Button>
            </div>
          )}
        </form>
      </Section>

      {(usesPeriods || (year.periods?.length ?? 0) > 0) && (
        <Section title="Periods" description="Terms, semesters or any divisions the school uses. They sit inside the year and cannot overlap; the gaps between them are the breaks.">
          <Periods schoolId={schoolId} year={year} editable={editable} />
        </Section>
      )}
    </div>
  );
}

function Periods({ schoolId, year, editable }: { schoolId: string; year: AcademicYear; editable: boolean }) {
  const add = useMutation();
  const [name, setName] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const periods = year.periods ?? [];

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const result = await add.run("add", `/schools/${schoolId}/academic-years/${year.id}/periods`, { json: { name: name.trim(), startDate, endDate } });
    if (result.ok) {
      setName("");
      setStartDate("");
      setEndDate("");
    }
  }

  // A break chosen on the timeline becomes the new period's dates, ready to be trimmed and named.
  function pick(gap: { startDate: string; endDate: string }) {
    setStartDate(gap.startDate);
    setEndDate(gap.endDate);
    document.getElementById("period-name")?.focus();
  }

  return (
    <div className="flex flex-col gap-4">
      <PeriodTimeline year={year} periods={periods} draft={{ name: name.trim(), startDate, endDate }} onPick={editable ? pick : undefined} />
      {periods.length === 0 ? (
        <p className="text-sm text-muted-foreground">No periods yet.</p>
      ) : (
        <ul className="divide-y divide-border panel" aria-label="Periods">
          {periods.map((period) => (
            <PeriodRow key={`${period.id}-${period.updatedAt}`} schoolId={schoolId} period={period} editable={editable} />
          ))}
        </ul>
      )}
      {editable && (
        <form onSubmit={create} className="flex flex-col gap-3 panel p-4" noValidate aria-label="New period">
          <h3 className="font-medium">Add a period</h3>
          {add.error && <Alert tone="error">{add.error}</Alert>}
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField id="period-name" label="Period name" value={name} onChange={(e) => setName(e.target.value)} error={add.fields.name} placeholder="Term 1" />
            <TextField id="period-start" label="Starts" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} error={add.fields.startDate} />
            <TextField id="period-end" label="Ends" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} error={add.fields.endDate} />
          </div>
          <div>
            <Button type="submit" disabled={add.busy !== null}>
              {add.busy ? "Adding…" : "Add period"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function PeriodRow({ schoolId, period, editable }: { schoolId: string; period: AcademicPeriod; editable: boolean }) {
  const { run, busy, error, fields, clear } = useMutation();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(period.name);
  const [startDate, setStartDate] = useState(period.startDate);
  const [endDate, setEndDate] = useState(period.endDate);
  const url = `/schools/${schoolId}/academic-periods/${period.id}`;

  if (!editing) {
    return (
      <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <p className="font-medium">{period.name}</p>
          <p className="text-sm text-muted-foreground">
            {dateOnly(period.startDate)} to {dateOnly(period.endDate)}
          </p>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        {editable && (
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setEditing(true)} aria-label={`Edit ${period.name}`}>
              Edit
            </Button>
            <Button variant="secondary" disabled={busy !== null} onClick={() => run("delete", url, { method: "DELETE" })} aria-label={`Delete ${period.name}`}>
              Delete
            </Button>
          </div>
        )}
      </li>
    );
  }
  return (
    <li className="px-4 py-3">
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          const result = await run("save", url, { method: "PATCH", json: { name, startDate, endDate, expectedUpdatedAt: period.updatedAt } });
          if (result.ok) setEditing(false);
        }}
      >
        {error && <Alert tone="error">{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          <TextField id={`n-${period.id}`} label="Period name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
          <TextField id={`s-${period.id}`} label="Starts" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} error={fields.startDate} />
          <TextField id={`e-${period.id}`} label="Ends" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} error={fields.endDate} />
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={busy !== null}>
            {busy ? "Saving…" : "Save period"}
          </Button>
          <Button type="button" variant="secondary" onClick={() => (clear(), setEditing(false))}>
            Cancel
          </Button>
        </div>
      </form>
    </li>
  );
}
