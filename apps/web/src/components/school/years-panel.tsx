"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { dateOnly, suggestYearName, YEAR_STATUS, yearTone } from "@/lib/labels";
import type { AcademicYears } from "@/lib/types";
import { useMutation } from "./use-mutation";

/** The school's academic years, newest first, and a form to add one. */
export function YearsPanel({ schoolId, data, canManage }: { schoolId: string; data: AcademicYears; canManage: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const [open, setOpen] = useState(data.years.length === 0);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const suggestion = suggestYearName(data.settings.yearNaming, startDate, endDate);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const result = await run("create", `/schools/${schoolId}/academic-years`, {
      json: { ...(name.trim() || suggestion ? { name: name.trim() || suggestion } : {}), startDate, endDate },
    });
    if (result.ok) {
      setName("");
      setNameTouched(false);
      setStartDate("");
      setEndDate("");
      setOpen(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {data.years.length === 0 ? (
        <p className="text-sm text-foreground/70">No academic years yet. Add the first one to begin.</p>
      ) : (
        <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15" aria-label="Academic years">
          {data.years.map((year) => (
            <li key={year.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div>
                <Link href={`/${schoolId}/academic-years/${year.id}`} className="font-medium underline">
                  {year.name}
                </Link>
                <p className="text-sm text-foreground/70">
                  {dateOnly(year.startDate)} to {dateOnly(year.endDate)}
                  {data.settings.usesAcademicPeriods && ` · ${year.periodCount} ${year.periodCount === 1 ? "period" : "periods"}`}
                </p>
              </div>
              <Badge tone={yearTone(year.status)}>{YEAR_STATUS[year.status]}</Badge>
            </li>
          ))}
        </ul>
      )}

      {canManage &&
        (open ? (
          <form onSubmit={create} className="flex flex-col gap-4 rounded-md border border-foreground/15 p-4" noValidate aria-label="New academic year">
            <h3 className="font-medium">New academic year</h3>
            {error && <Alert tone="error">{error}</Alert>}
            <div className="grid gap-4 sm:grid-cols-3">
              <TextField id="year-start" label="Starts" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} error={fields.startDate} />
              <TextField id="year-end" label="Ends" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} error={fields.endDate} />
              <TextField
                id="year-name"
                label="Name"
                value={nameTouched ? name : name || suggestion}
                onChange={(e) => (setNameTouched(true), setName(e.target.value))}
                error={fields.name}
                hint={data.settings.yearNaming === "CUSTOM" ? "Choose a name." : "Suggested from the dates. Change it if you like."}
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" disabled={busy !== null}>
                {busy ? "Adding…" : "Add academic year"}
              </Button>
              {data.years.length > 0 && (
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        ) : (
          <div>
            <Button onClick={() => setOpen(true)}>Add academic year</Button>
          </div>
        ))}
    </div>
  );
}
