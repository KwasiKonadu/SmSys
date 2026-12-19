import Link from "next/link";
import { Suspense } from "react";
import { STAGES } from "@/lib/labels";
import { getAccess, getSession } from "@/lib/server-api";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Welcome />
      </Suspense>
    </main>
  );
}

async function Welcome() {
  const [session, access] = await Promise.all([getSession(), getAccess()]);
  if (!session || !access) return null; // The layout redirects in this case.

  return (
    <>
      <h1 className="text-2xl font-semibold">
        Welcome, {session.user.fullName}
      </h1>
      <p className="mt-1 text-sm text-foreground/70">{session.user.email}</p>

      {!session.user.emailVerifiedAt && (
        <p role="status" className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          Your email address is not verified.{" "}
          <Link href="/account" className="underline">
            Verify it from your account page
          </Link>
          .
        </p>
      )}

      <h2 className="mt-8 text-lg font-medium">Your schools</h2>
      {access.schools.length === 0 ? (
        <p className="mt-2 text-sm text-foreground/70">
          You are not a member of any school yet.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-foreground/10 rounded-md border border-foreground/15">
          {access.schools.map(({ school, roles, emailVerificationRequired }) => (
            <li key={school.id} className="flex justify-between gap-4 px-4 py-3">
              <span>
                {emailVerificationRequired ? (
                  <>
                    {school.name}
                    <span className="ml-2 text-sm text-amber-700">Opens once your email is verified</span>
                  </>
                ) : (
                  <Link href={`/${school.slug}`} className="underline">
                    {school.name}
                  </Link>
                )}
                {school.status === "SUSPENDED" && (
                  <span className="ml-2 text-sm text-red-700">
                    {STAGES.SUSPENDED}: access is closed until the platform reactivates it
                  </span>
                )}
              </span>
              <span className="text-sm text-foreground/70">
                {roles.map((role) => role.name).join(", ") || "No role"}
              </span>
            </li>
          ))}
        </ul>
      )}

    </>
  );
}
