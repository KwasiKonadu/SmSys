"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { Popup } from "@/components/ui/popup";
import { TextField } from "@/components/ui/text-field";
import { dateOnly } from "@/lib/labels";
import type { StudentDocument } from "@/lib/types";

const CATEGORIES = ["Birth certificate", "Medical", "Previous school record", "Identification", "Other"];

/** Private documents of one student. Files are downloaded through the API, never linked from storage. */
export function StudentDocumentsPanel({ schoolId, studentId, documents, canManage }: { schoolId: string; studentId: string; documents: StudentDocument[]; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const base = `/schools/${schoolId}/students/${studentId}/documents`;

  return (
    <Section
      title="Documents"
      description="Birth certificates, medical and previous-school records. Visible only to those allowed to see student documents."
      actions={
        canManage && (
          <Popup title="Add a document" trigger={<><Plus aria-hidden className="h-4 w-4" />Add document</>}>
            {(close) => <DocumentForm base={base} onAdded={close} />}
          </Popup>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        {documents.length === 0 ? (
          <p className="text-sm text-muted-foreground">No documents.</p>
        ) : (
          <ul aria-label="Documents" className="divide-y divide-border panel">
            {documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <div>
                  <p className="font-medium">{d.title}</p>
                  <p className="text-muted-foreground">
                    {d.category} · {d.fileName}
                    {d.expiresOn && ` · expires ${dateOnly(d.expiresOn)}`}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {d.expired && <Badge tone="bad">Expired</Badge>}
                  <a className="link" href={`/api${base}/${d.id}/content`} download>
                    Download {d.title}
                  </a>
                  {canManage && (
                    <Button variant="secondary" disabled={busy !== null} aria-label={`Remove ${d.title}`} onClick={() => run("remove", `${base}/${d.id}`, { method: "DELETE" })}>
                      Remove
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

function DocumentForm({ base, onAdded }: { base: string; onAdded: () => void }) {
  const { run, busy, error } = useMutation();
  const [category, setCategory] = useState("Birth certificate");
  const [title, setTitle] = useState("");
  const [issuedOn, setIssuedOn] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <form
      noValidate
      aria-label="Add a document"
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setProblem(null);
        if (!file) return setProblem("Choose a file.");
        if (!title.trim()) return setProblem("Give the document a title.");
        const query = new URLSearchParams({ category: category.trim(), title: title.trim(), fileName: file.name });
        if (issuedOn) query.set("issuedOn", issuedOn);
        if (expiresOn) query.set("expiresOn", expiresOn);
        const result = await run("upload", `${base}?${query}`, { body: file, contentType: file.type });
        if (result.ok) onAdded();
      }}
    >
      {error && (
        <div>
          <Alert tone="error">{error}</Alert>
        </div>
      )}
      {problem && (
        <div>
          <Alert tone="error">{problem}</Alert>
        </div>
      )}
      <TextField id="document-category" label="Document category" list="document-categories" value={category} onChange={(e) => setCategory(e.target.value)} />
      <datalist id="document-categories">
        {CATEGORIES.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <TextField id="document-title" label="Document title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <TextField id="document-issued" label="Issued on" type="date" value={issuedOn} onChange={(e) => setIssuedOn(e.target.value)} />
      <TextField id="document-expires" label="Expires on" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="document-file" className="text-xs font-medium text-muted-foreground">
          File
        </label>
        <input id="document-file" type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <p className="text-xs text-muted-foreground">PDF, PNG or JPEG, up to 5 MiB.</p>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={busy !== null}>
          {busy === "upload" ? "Uploading…" : "Upload document"}
        </Button>
      </div>
    </form>
  );
}
