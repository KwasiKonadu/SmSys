"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";

/** A school's address in the table, which the platform may change. */
export function SchoolAddress({ schoolId, slug, canChange }: { schoolId: string; slug: string; canChange: boolean }) {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("slug") ?? "").trim();
    const result = await api(`/platform/schools/${schoolId}/slug`, { method: "PATCH", json: { slug: value }, csrfToken });
    if (!result.ok) return setError(result.fields.slug ?? result.message);
    setEditing(false);
    setError(null);
    router.refresh();
  }

  if (!editing) {
    return (
      <span className="flex items-center gap-2">
        <a href={`/${slug}/login`} className="underline">
          /{slug}
        </a>
        {canChange && (
          <button type="button" className="text-xs text-foreground/60 underline" aria-label={`Change the address ${slug}`} onClick={() => setEditing(true)}>
            change
          </button>
        )}
      </span>
    );
  }
  return (
    <form onSubmit={save} className="flex flex-col gap-1">
      <input name="slug" defaultValue={slug} aria-label="New address" autoFocus className="w-40 rounded-md border border-foreground/25 bg-background px-2 py-1" />
      <span className="text-xs text-foreground/60">Old links to this school will stop working.</span>
      {error && <span className="text-xs text-red-600">{error}</span>}
      <span className="flex gap-2">
        <Button type="submit" className="h-7 px-2 text-xs">
          Save
        </Button>
        <Button variant="secondary" className="h-7 px-2 text-xs" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </span>
    </form>
  );
}
