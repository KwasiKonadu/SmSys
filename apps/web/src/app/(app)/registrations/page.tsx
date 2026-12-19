import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { formatDate, SCHOOL_TYPES, STAGES, stageTone } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import type { RegistrationSummary, Stage } from "@/lib/types";
import { NewRegistrationButton } from "./new-registration-button";

export const metadata = { title: "School registrations · School Management" };

export default function RegistrationsPage() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">School registrations</h1>
        <NewRegistrationButton />
      </div>
      <p className="mt-1 text-sm text-foreground/70">
        Register a school, follow its verification, and correct anything the platform team asks you
        to. Only you can see your registrations.
      </p>
      <Suspense fallback={<p className="mt-6 text-sm">Loading…</p>}>
        <List />
      </Suspense>
    </main>
  );
}

async function List() {
  const result = await serverGet<RegistrationSummary[]>("/registrations");
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") return null;

  if (result.data.length === 0) {
    return <p className="mt-8 text-sm text-foreground/70">You have not registered a school yet.</p>;
  }
  return (
    <ul className="mt-6 divide-y divide-foreground/10 rounded-md border border-foreground/15">
      {result.data.map((r) => {
        const stage: Stage = r.school?.status ?? r.status;
        return (
          <li key={r.id}>
            <Link href={`/registrations/${r.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-foreground/5">
              <span>
                <span className="font-medium">{r.name ?? "Untitled registration"}</span>
                <span className="block text-sm text-foreground/60">
                  {r.schoolType ? SCHOOL_TYPES[r.schoolType] : "Type not set"} · {r.countryCode} · started {formatDate(r.createdAt)}
                </span>
              </span>
              <Badge tone={stageTone(stage)}>{STAGES[stage]}</Badge>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
