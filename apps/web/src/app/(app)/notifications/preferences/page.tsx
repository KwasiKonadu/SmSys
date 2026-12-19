import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PreferencesForm } from "@/components/notifications/preferences-form";
import { PushDevices } from "@/components/notifications/push-devices";
import type { Devices, Preferences } from "@/components/notifications/types";
import { Alert } from "@/components/ui/section";
import { getAccess, serverGet } from "@/lib/server-api";

export const metadata = { title: "Notification preferences · School Management" };

export default function PreferencesPage(props: PageProps<"/notifications/preferences">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content search={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ search }: { search: Promise<Record<string, string | string[] | undefined>> }) {
  const [q, access] = await Promise.all([search, getAccess()]);
  if (!access) redirect("/login?reason=expired");
  const schools = access.schools.map((s) => s.school);
  const school = schools.find((s) => s.id === q.school) ?? schools[0];
  const [preferences, devices] = await Promise.all([
    school ? serverGet<Preferences>(`/me/notifications/preferences?schoolId=${school.id}`) : null,
    serverGet<Devices>("/me/notifications/push-subscriptions"),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Notification preferences</h1>
        <p className="mt-1 text-sm"><Link className="underline" href="/notifications">Back to notifications</Link></p>
      </div>
      {schools.length > 1 && (
        <nav aria-label="Schools" className="flex flex-wrap gap-4 text-sm">
          {schools.map((s) => <Link key={s.id} href={`/notifications/preferences?school=${s.id}`} aria-current={s.id === school?.id ? "page" : undefined} className={s.id === school?.id ? "font-semibold" : "underline"}>{s.name}</Link>)}
        </nav>
      )}
      {!school && <Alert>You do not belong to a school yet.</Alert>}
      {school && preferences?.status === "ok" && <PreferencesForm key={school.id} schoolId={school.id} data={preferences.data} />}
      {devices.status === "ok" && <PushDevices devices={devices.data} />}
    </div>
  );
}
