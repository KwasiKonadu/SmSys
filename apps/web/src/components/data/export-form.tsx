"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";

const STATUSES: Record<string, string[]> = {
  students: ["DRAFT", "ACTIVE", "INACTIVE", "GRADUATED", "WITHDRAWN", "TRANSFERRED", "ARCHIVED"],
  staff: ["ACTIVE", "INACTIVE", "LEFT", "ARCHIVED"],
  enrollments: ["ACTIVE", "PROMOTED", "REPEATED", "GRADUATED", "TRANSFERRED", "WITHDRAWN"],
  exam_results: ["INCOMPLETE", "CALCULATED", "UNDER_REVIEW", "APPROVED", "FINALIZED"],
};
const words = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, " ");

export interface Kind {
  key: string;
  label: string;
  filters: string[];
  allowed: boolean;
}

export function ExportForm({ schoolId, kinds, years, units }: { schoolId: string; kinds: Kind[]; years: { id: string; name: string }[]; units: { id: string; name: string }[] }) {
  const { run, busy, error } = useMutation();
  const [kind, setKind] = useState("");
  const [format, setFormat] = useState("CSV");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const chosen = kinds.find((k) => k.key === kind);
  const set = (key: string) => (e: { target: { value: string } }) => setFilters((now) => ({ ...now, [key]: e.target.value }));
  const has = (key: string) => chosen?.filters.includes(key);

  return (
    <form
      aria-label="New export"
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const applied = Object.fromEntries(Object.entries(filters).filter(([k, v]) => v && has(k)));
        await run("export", `/schools/${schoolId}/exports`, { json: { kind, format, filters: applied } });
      }}
    >
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField id="kind" label="Records" options={Object.fromEntries(kinds.filter((k) => k.allowed).map((k) => [k.key, k.label]))} value={kind} onChange={(e) => { setKind(e.target.value); setFilters({}); }} />
        <SelectField id="format" label="Format" options={{ CSV: "CSV", XLSX: "Excel (XLSX)" }} value={format} onChange={(e) => setFormat(e.target.value)} />
        {has("academicYearId") && <SelectField id="year" label="Academic year" placeholder="All years" options={Object.fromEntries(years.map((y) => [y.id, y.name]))} value={filters.academicYearId ?? ""} onChange={set("academicYearId")} />}
        {has("unitId") && <SelectField id="unit" label="Class or unit" placeholder="All" options={Object.fromEntries(units.map((u) => [u.id, u.name]))} value={filters.unitId ?? ""} onChange={set("unitId")} />}
        {has("status") && <SelectField id="status" label="Status" placeholder="Any" options={Object.fromEntries((STATUSES[kind] ?? []).map((s) => [s, words(s)]))} value={filters.status ?? ""} onChange={set("status")} />}
        {has("from") && <TextField id="from" label="From" type="date" value={filters.from ?? ""} onChange={set("from")} />}
        {has("to") && <TextField id="to" label="To" type="date" value={filters.to ?? ""} onChange={set("to")} />}
      </div>
      <div><Button type="submit" disabled={!kind || busy !== null}>Create export</Button></div>
    </form>
  );
}

export function FullExportButton({ schoolId }: { schoolId: string }) {
  const { run, busy, error } = useMutation();
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div className="flex flex-col gap-2 text-sm">
      {error && <Alert tone="error">{error}</Alert>}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        I understand this file holds the school’s personal and financial records
      </label>
      <div>
        <Button disabled={!confirmed || busy !== null} onClick={() => run("full", `/schools/${schoolId}/exports`, { json: { kind: "FULL_SCHOOL", format: "ZIP" } })}>Export all school data</Button>
      </div>
    </div>
  );
}
