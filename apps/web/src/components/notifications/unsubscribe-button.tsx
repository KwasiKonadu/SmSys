"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { api } from "@/lib/api-client";

export function UnsubscribeButton({ token, school }: { token: string; school: string }) {
  const [state, setState] = useState<"ready" | "busy" | "done" | "failed">("ready");
  if (state === "done") return <Alert tone="good">You will no longer receive emails from {school} about school activity. Important account notices are still sent.</Alert>;
  return (
    <div className="flex flex-col gap-3">
      {state === "failed" && <Alert tone="error">That did not work. Try again.</Alert>}
      <p className="text-sm">Stop emails from {school} about school activity to this address?</p>
      <div>
        <Button disabled={state === "busy"} onClick={async () => {
          setState("busy");
          const result = await api("/unsubscribe", { method: "POST", json: { token } });
          setState(result.ok ? "done" : "failed");
        }}>Unsubscribe</Button>
      </div>
    </div>
  );
}
