"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { api } from "@/lib/api-client";
import { DOCUMENT_TYPES, formatDate, formatSize } from "@/lib/labels";
import type { Registration, RegistrationDocument } from "@/lib/types";

const ACCEPTED = ["application/pdf", "image/png", "image/jpeg"];
const MAX_BYTES = 5 * 1024 * 1024;
const REVIEW_TONE = { PENDING: "neutral", ACCEPTED: "good", REJECTED: "bad" } as const;

/**
 * Documents, uploads and (for platform reviewers) document review.
 * `base` is the registration's API path. Who may upload, remove or review is
 * decided by the API; `canUpload` and `canReview` only decide what is shown.
 */
export function DocumentsPanel({
  registration,
  base,
  canUpload,
  canReview,
}: {
  registration: Registration;
  base: string;
  canUpload: boolean;
  canReview: boolean;
}) {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const fileInput = useRef<HTMLInputElement>(null);
  const [type, setType] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState<{ id: string; note: string } | null>(null);

  const refresh = () => router.refresh();

  async function upload(event: FormEvent) {
    event.preventDefault();
    const file = fileInput.current?.files?.[0];
    if (!type) return setError("Choose what kind of document this is");
    if (!file) return setError("Choose a file");
    if (!ACCEPTED.includes(file.type)) return setError("Upload a PDF, PNG or JPEG file");
    if (file.size > MAX_BYTES) return setError("Files may be at most 5 MB");

    setBusy(true);
    setError(null);
    const result = await api(`${base}/documents?type=${encodeURIComponent(type)}&fileName=${encodeURIComponent(file.name)}`, {
      method: "POST",
      body: file,
      contentType: file.type,
      csrfToken,
    });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    if (fileInput.current) fileInput.current.value = "";
    setType("");
    refresh();
  }

  async function remove(doc: RegistrationDocument) {
    setError(null);
    const result = await api(`${base}/documents/${doc.id}`, { method: "DELETE", csrfToken });
    if (!result.ok) return setError(result.message);
    refresh();
  }

  async function review(doc: RegistrationDocument, status: "ACCEPTED" | "REJECTED", note?: string) {
    setError(null);
    const result = await api(`${base}/documents/${doc.id}/review`, {
      method: "POST",
      json: { status, ...(note ? { note } : {}) },
      csrfToken,
    });
    if (!result.ok) return setError(result.fields.note ?? result.message);
    setRejecting(null);
    refresh();
  }

  const documents = registration.documents;
  return (
    <div className="flex flex-col gap-5">
      {error && <Alert tone="error">{error}</Alert>}

      {registration.requirements.length === 0 && (
        <p className="text-sm text-foreground/70">
          Documents are optional. A registration certificate or identification helps the platform team check the school.
        </p>
      )}

      <ul className="flex flex-col gap-1 text-sm">
        {registration.requirements.map((r) => (
          <li key={r.type} className="flex items-center gap-2">
            <Badge tone={r.accepted ? "good" : r.uploaded ? "info" : "warn"}>
              {r.accepted ? "Accepted" : r.uploaded ? "Provided" : "Needed"}
            </Badge>
            {r.label}
          </li>
        ))}
      </ul>

      {documents.length === 0 ? (
        <p className="text-sm text-foreground/70">No documents have been uploaded.</p>
      ) : (
        <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15">
          {documents.map((doc) => (
            <li key={doc.id} className={`flex flex-col gap-2 px-4 py-3 ${doc.removedAt ? "opacity-60" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium">{DOCUMENT_TYPES[doc.type] ?? doc.typeLabel}</p>
                  <p className="text-sm">
                    <a href={`/api${base}/documents/${doc.id}/content`} className="underline" download>
                      {doc.fileName}
                    </a>{" "}
                    <span className="text-foreground/60">
                      · {formatSize(doc.sizeBytes)} · {formatDate(doc.uploadedAt)}
                      {doc.uploadedBy ? ` · ${doc.uploadedBy}` : ""}
                    </span>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {doc.removedAt ? <Badge>Removed</Badge> : <Badge tone={REVIEW_TONE[doc.reviewStatus]}>{doc.reviewStatus.toLowerCase()}</Badge>}
                  {canUpload && !doc.removedAt && (
                    <Button variant="secondary" className="h-8 px-3" onClick={() => remove(doc)}>
                      Remove
                    </Button>
                  )}
                </div>
              </div>
              {doc.reviewNote && (
                <p className="text-sm text-foreground/70">
                  Review note{doc.reviewedBy ? ` (${doc.reviewedBy})` : ""}: {doc.reviewNote}
                </p>
              )}
              {canReview && !doc.removedAt && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="secondary" className="h-8 px-3" onClick={() => review(doc, "ACCEPTED")} disabled={doc.reviewStatus === "ACCEPTED"}>
                    Accept
                  </Button>
                  {rejecting?.id === doc.id ? (
                    <>
                      <input
                        aria-label="Why is this document rejected?"
                        placeholder="What is wrong with it?"
                        value={rejecting.note}
                        onChange={(e) => setRejecting({ id: doc.id, note: e.target.value })}
                        className="h-8 min-w-60 rounded-md border border-foreground/25 bg-transparent px-2 text-sm"
                      />
                      <Button className="h-8 px-3" onClick={() => review(doc, "REJECTED", rejecting.note.trim())}>
                        Confirm rejection
                      </Button>
                      <Button variant="secondary" className="h-8 px-3" onClick={() => setRejecting(null)}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button variant="secondary" className="h-8 px-3" onClick={() => setRejecting({ id: doc.id, note: "" })}>
                      Reject
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {canUpload && (
        <form onSubmit={upload} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <SelectField id="document-type" label="Add a document" options={DOCUMENT_TYPES} value={type} onChange={(e) => setType(e.target.value)} placeholder="What is it?" />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="document-file" className="text-sm font-medium">
              File (PDF, PNG or JPEG, up to 5 MB)
            </label>
            <input id="document-file" ref={fileInput} type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" className="text-sm" />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? "Uploading…" : "Upload"}
          </Button>
        </form>
      )}
    </div>
  );
}
