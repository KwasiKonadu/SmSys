"use client";

import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";

export function DeliveryActions({ schoolId, id, retryable, cancellable }: { schoolId: string; id: string; retryable: boolean; cancellable: boolean }) {
  const { run, busy, error } = useMutation();
  const base = `/schools/${schoolId}/notifications/deliveries/${id}`;
  return (
    <div className="flex flex-col gap-2">
      {error && <Alert tone="error">{error}</Alert>}
      <div className="flex gap-2">
        {retryable && <Button disabled={busy !== null} onClick={() => run("retry", `${base}/retry`, { json: {} })}>Retry delivery</Button>}
        {cancellable && <Button variant="secondary" disabled={busy !== null} onClick={() => run("cancel", `${base}/cancel`, { json: {} })}>Cancel delivery</Button>}
      </div>
    </div>
  );
}
