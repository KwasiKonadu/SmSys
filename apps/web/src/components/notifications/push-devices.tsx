"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { formatDate } from "@/lib/labels";
import type { Devices } from "./types";

const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export function PushDevices({ devices }: { devices: Devices }) {
  const { run, busy, error, setError } = useMutation();
  const [working, setWorking] = useState(false);

  async function enable() {
    setWorking(true);
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return setError("This browser does not support push notifications.");
      if ((await Notification.requestPermission()) !== "granted") return setError("Notifications are blocked for this site in your browser.");
      await navigator.serviceWorker.register("/sw.js");
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(devices.publicKey!) });
      const { endpoint, keys } = subscription.toJSON();
      await run("add", "/me/notifications/push-subscriptions", { json: { endpoint, keys, label: navigator.userAgent.slice(0, 80) } });
    } catch {
      setError("The browser could not register for push notifications.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <Section title="Push notifications" description="Devices that may show your notifications.">
      <div className="flex flex-col gap-3 text-sm">
        {error && <Alert tone="error">{error}</Alert>}
        {!devices.available && <p className="text-foreground/70">Push notifications are not set up on this system.</p>}
        {devices.items.length === 0 ? <p className="text-foreground/70">No devices registered.</p> : (
          <ul aria-label="Devices" className="divide-y divide-foreground/10">
            {devices.items.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                <span>{d.label ?? "A browser"} · added {formatDate(d.createdAt)}</span>
                <Button variant="secondary" disabled={busy !== null} onClick={() => run(d.id, `/me/notifications/push-subscriptions/${d.id}`, { method: "DELETE" })}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
        {devices.available && devices.publicKey && <div><Button variant="secondary" disabled={working || busy !== null} onClick={enable}>Enable on this browser</Button></div>}
      </div>
    </Section>
  );
}
