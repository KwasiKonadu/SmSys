"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";

export function UploadForm({ schoolId, types, limits }: { schoolId: string; types: { type: string; label: string }[]; limits: { maxBytes: number; maxRows: number } }) {
  const largest = `${+(limits.maxBytes / 1024 / 1024).toFixed(1)} MiB`;
  const router = useRouter();
  const { run, busy, error, setError } = useMutation();
  const [type, setType] = useState("");
  const [file, setFile] = useState<File | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!type || !file) return setError("Choose what the file contains and the file itself.");
    // Checked here because a body far over the limit never gets as far as a clear answer.
    if (file.size > limits.maxBytes) return setError(`Files may be at most ${largest}. Split the file.`);
    const query = new URLSearchParams({ type, fileName: file.name });
    const result = await run<{ id: string }>("upload", `/schools/${schoolId}/imports?${query}`, { body: file, contentType: "application/octet-stream", refresh: false });
    if (result.ok) router.push(`/${schoolId}/data/imports/${result.data.id}`);
  }

  return (
    <form onSubmit={submit} aria-label="Upload a file" className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      <SelectField id="import-type" label="What the file contains" options={Object.fromEntries(types.map((t) => [t.type, t.label]))} value={type} onChange={(e) => setType(e.target.value)} />
      <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
        CSV or XLSX file
        <input type="file" accept=".csv,.txt,.tsv,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm font-normal" />
      </label>
      <p className="text-xs text-muted-foreground">At most {largest} and {limits.maxRows.toLocaleString("en")} rows. Nothing is written to your records until you have checked the preview and approved it.</p>
      <div><Button type="submit" disabled={busy !== null}>{busy ? "Uploading…" : "Upload"}</Button></div>
    </form>
  );
}
