import { Breadcrumb } from "@/components/ui/breadcrumb";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PushDevices } from "@/components/notifications/push-devices";
import type { Devices } from "@/components/notifications/types";
import { getAccess, serverGet } from "@/lib/server-api";

export const metadata = { title: "Notification devices · School Management" };

export default function DevicesPage() {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content /></Suspense>
    </main>
  );
}

async function Content() {
  const [access, devices] = await Promise.all([getAccess(), serverGet<Devices>("/me/notifications/push-subscriptions")]);
  if (!access) redirect("/login?reason=expired");
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Breadcrumb items={[{ label: "Notifications", href: "/notifications" }, { label: "Devices" }]} />
        <h1 className="mt-2 page-title">Notification devices</h1>
      </div>
      {devices.status === "ok" && <PushDevices devices={devices.data} />}
    </div>
  );
}
