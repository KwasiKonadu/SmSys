import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getAccess } from "@/lib/server-api";

/** Where signing in leads: the platform for its administrators, a person's school if they have just one. */
export default function StartPage() {
  return (
    <Suspense fallback={<p className="page text-sm">Loading…</p>}>
      <Go />
    </Suspense>
  );
}

async function Go(): Promise<null> {
  const access = await getAccess();
  if (access?.platform.permissions.includes("platform.registrations.read")) redirect("/platform");
  const open = access?.schools.filter((s) => !s.emailVerificationRequired) ?? [];
  if (open.length === 1 && access?.schools.length === 1) redirect(`/${open[0]!.school.slug}`);
  redirect("/");
}
