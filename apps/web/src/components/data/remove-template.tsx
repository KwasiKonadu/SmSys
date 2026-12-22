"use client";

import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";

export function RemoveTemplate({ schoolId, id, name }: { schoolId: string; id: string; name: string }) {
  const { run, busy, error } = useMutation();
  return (
    <>
      <Button variant="secondary" disabled={busy !== null} aria-label={`Remove ${name}`} onClick={() => run("remove", `/schools/${schoolId}/imports/templates/${id}`, { method: "DELETE" })}>Remove</Button>
      {error && <span role="alert" className="text-destructive">{error}</span>}
    </>
  );
}
