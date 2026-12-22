"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import type { StructureKind } from "@/lib/types";

const STREAMS = { "1": "None", "2": "Two (A, B)", "3": "Three (A, B, C)", "4": "Four (A to D)", "5": "Five (A to E)", "6": "Six (A to F)" };
const LIMIT = 60;

/** Makes a run of numbered units of one tier in one go: Grade 1 to Grade 6, or Primary 1A to Primary 6C. */
export function AddSeveral({
  schoolId,
  kind,
  year,
  existing,
  onDone,
}: {
  schoolId: string;
  kind: StructureKind;
  year: { id: string; name: string } | null;
  existing: string[];
  onDone: () => void;
}) {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const [prefix, setPrefix] = useState(kind.name);
  const [from, setFrom] = useState("1");
  const [to, setTo] = useState("6");
  const [streams, setStreams] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);

  const first = Number(from);
  const last = Number(to);
  const valid = prefix.trim() !== "" && Number.isInteger(first) && Number.isInteger(last) && first >= 0 && last >= first;
  const letters = Array.from({ length: Number(streams) }, (_, i) => String.fromCharCode(65 + i));
  const numbers = valid ? Array.from({ length: Math.min(last - first + 1, LIMIT) }, (_, i) => first + i) : [];
  const names = numbers.flatMap((n) => (letters.length === 1 ? [`${prefix.trim()} ${n}`] : letters.map((l) => `${prefix.trim()} ${n}${l}`)));
  const have = new Set(existing.map((n) => n.toLowerCase()));
  const missing = names.filter((n) => !have.has(n.toLowerCase()));
  const tooMany = valid && last - first + 1 > LIMIT;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setDone(0);
    // One at a time, so they keep their order and a refusal stops at a known place.
    for (const [i, name] of missing.entries()) {
      const made = await api(`/schools/${schoolId}/structure/units`, {
        method: "POST",
        csrfToken,
        json: { kindId: kind.id, name, sortOrder: have.size + i, ...(year && { academicYearId: year.id }) },
      });
      if (!made.ok) {
        setError(i ? `${name}: ${made.message} (${i} added before this; trying again skips them.)` : `${name}: ${made.message}`);
        setDone(null);
        router.refresh();
        return;
      }
      setDone(i + 1);
    }
    router.refresh();
    onDone();
  }

  const id = (name: string) => `several-${kind.id}-${name}`;

  return (
    <form noValidate aria-label={`Add several ${kind.pluralName.toLowerCase()}`} onSubmit={submit} className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      {year && <Alert tone="info">These are set up for each year. They will be added to {year.name}.</Alert>}
      <TextField id={id("name")} label="Name" value={prefix} onChange={(e) => setPrefix(e.target.value)} hint="Each one is this name and a number." />
      <TextField id={id("from")} label="First number" type="number" min={0} value={from} onChange={(e) => setFrom(e.target.value)} />
      <TextField id={id("to")} label="Last number" type="number" min={0} value={to} onChange={(e) => setTo(e.target.value)} />
      <SelectField id={id("streams")} label="Streams in each" value={streams} onChange={(e) => setStreams(e.target.value)} options={STREAMS} />

      <div aria-live="polite" className="flex flex-col gap-2">
        <p className="text-sm font-semibold">
          {names.length ? `Preview: ${missing.length} to add${names.length > missing.length ? `, ${names.length - missing.length} already there` : ""}` : "Enter a name and the numbers to start from and end at."}
        </p>
        {tooMany && <p className="text-xs text-muted-foreground">Only the first {LIMIT} numbers are made at a time.</p>}
        <ul aria-label="To add" className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto text-xs">
          {names.map((n) => (
            <li key={n} className={`rounded-full border px-2.5 py-1 ${have.has(n.toLowerCase()) ? "border-navy-200 text-muted-foreground line-through" : "border-emerald-300 bg-emerald-50 text-emerald-800"}`}>
              {n}
            </li>
          ))}
        </ul>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="submit" disabled={done !== null || missing.length === 0}>
          {done !== null ? `Adding ${done} of ${missing.length}…` : `Add ${missing.length || ""} ${missing.length === 1 ? kind.name.toLowerCase() : kind.pluralName.toLowerCase()}`.replace("  ", " ")}
        </Button>
      </div>
    </form>
  );
}
