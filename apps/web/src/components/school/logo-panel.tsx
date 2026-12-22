"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { formatSize } from "@/lib/labels";
import { useMutation } from "./use-mutation";

const TYPES = ["image/png", "image/jpeg"];

/** Upload, replace or remove the school's logo (PNG or JPEG, up to 1 MB). */
export function LogoPanel({
  schoolId,
  logo,
  version,
  canManage,
}: {
  schoolId: string;
  logo: { contentType: string; sizeBytes: number } | null;
  version: string | null;
  canManage: boolean;
}) {
  const { run, busy, error, setError } = useMutation();
  const [picked, setPicked] = useState(0);

  async function upload(file: File | undefined) {
    if (!file) return;
    if (!TYPES.includes(file.type)) return setError("Choose a PNG or JPEG image.");
    if (file.size > 1024 * 1024) return setError("The logo must be 1 MB or smaller.");
    await run("upload", `/schools/${schoolId}/logo`, { method: "PUT", body: file, contentType: file.type });
    setPicked((n) => n + 1); // clears the file input
  }

  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      {logo ? (
        <div className="flex items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API */}
          <img src={`/api/schools/${schoolId}/logo?v=${version ?? ""}`} alt="Current school logo" className="h-20 w-20 rounded border border-navy-200 object-contain p-1" />
          <p className="text-sm text-muted-foreground">
            {logo.contentType === "image/png" ? "PNG" : "JPEG"}, {formatSize(logo.sizeBytes)}
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No logo yet.</p>
      )}
      {canManage && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="logo-file">
            {logo ? "Replace logo" : "Upload logo"}
          </label>
          <input
            key={picked}
            id="logo-file"
            type="file"
            accept="image/png,image/jpeg"
            disabled={busy !== null}
            onChange={(e) => void upload(e.target.files?.[0])}
            className="text-sm"
          />
          {busy === "upload" && <span className="text-sm">Uploading…</span>}
          {logo && (
            <Button variant="secondary" disabled={busy !== null} onClick={() => run("remove", `/schools/${schoolId}/logo`, { method: "DELETE" })}>
              Remove logo
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
