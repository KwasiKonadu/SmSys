"use client";

import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { useMutation } from "./use-mutation";

/** Declares setup finished. The API refuses, and says what is missing, while required items remain. */
export function CompleteSetup({ schoolId, ready }: { schoolId: string; ready: boolean }) {
  const { run, busy, error } = useMutation();
  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      <div>
        <Button disabled={!ready || busy !== null} onClick={() => run("complete", `/schools/${schoolId}/setup/complete`, { json: {} })}>
          {busy ? "Opening the school…" : "Finish setup and open the school"}
        </Button>
        {!ready && <p className="mt-2 text-sm text-muted-foreground">Available when every required item above is done.</p>}
      </div>
    </div>
  );
}
