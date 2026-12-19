"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import type { Column } from "./types";

/** Asks for the report as a file, with the filters and order on screen and the columns ticked. */
export function ReportExport({ schoolId, reportKey, columns, filters, sort, direction }: { schoolId: string; reportKey: string; columns: Column[]; filters: Record<string, string>; sort: string; direction: string }) {
  const { run, busy, error } = useMutation();
  const [left, setLeft] = useState<string[]>([]);
  const start = (format: "CSV" | "XLSX") =>
    run(format, `/schools/${schoolId}/reporting/reports/${reportKey}/exports`, { json: { format, filters, sort, direction, columns: columns.map((c) => c.key).filter((k) => !left.includes(k)) } });

  return (
    <div className="flex flex-col gap-3 text-sm">
      {error && <Alert tone="error">{error}</Alert>}
      <details>
        <summary className="cursor-pointer">Columns in the file</summary>
        <div className="mt-2 flex flex-wrap gap-3">
          {columns.map((c) => (
            <label key={c.key} className="flex items-center gap-1.5">
              <input type="checkbox" checked={!left.includes(c.key)} onChange={(e) => setLeft((now) => (e.target.checked ? now.filter((k) => k !== c.key) : [...now, c.key]))} />
              {c.label}
            </label>
          ))}
        </div>
      </details>
      <div className="flex gap-2">
        <Button disabled={busy !== null || left.length === columns.length} onClick={() => start("CSV")}>Export CSV</Button>
        <Button disabled={busy !== null || left.length === columns.length} onClick={() => start("XLSX")}>Export Excel</Button>
      </div>
    </div>
  );
}
