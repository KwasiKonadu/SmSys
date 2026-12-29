"use client";

import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";

/** When a procurement page cannot be loaded, such as when the server does not answer. */
export default function ProcurementError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="page flex flex-col items-start gap-3">
      <Alert tone="error">This page could not be loaded. Check your connection and try again.</Alert>
      <Button type="button" onClick={() => retry()}>Try again</Button>
    </main>
  );
}
