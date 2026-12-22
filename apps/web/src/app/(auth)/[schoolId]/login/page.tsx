import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { NoSchoolAccess } from "@/components/school/no-access";
import { getAccess, getSession } from "@/lib/server-api";
import type { PublicSchool } from "@/lib/types";
import { LoginForm } from "../../login/login-form";

export const metadata = { title: "Sign in · School Management" };

const API_URL = process.env.API_URL ?? "http://localhost:4000";

/** One school's sign-in page, at /<slug>/login. It signs in to that school's accounts, and no others. */
export default function SchoolLoginPage({ params }: PageProps<"/[schoolId]/login">) {
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-sm">
        <Suspense fallback={<p className="text-sm">Loading…</p>}>
          <SignIn params={params} />
        </Suspense>
      </div>
    </main>
  );
}

async function SignIn({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId: slug } = await params;
  const response = await fetch(`${API_URL}/public/schools/${encodeURIComponent(slug)}`, { cache: "no-store" });
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`API responded ${response.status}`);
  const school = (await response.json()) as PublicSchool;
  const session = await getSession();
  if (session) {
    const access = await getAccess();
    if (access?.schools.some((s) => s.school.slug === school.slug)) redirect(`/${school.slug}`);
    // Sending anyone else into the school would only answer "not found".
    return <NoSchoolAccess name={school.name} email={session.user.email} csrfToken={session.csrfToken} />;
  }

  return (
    <div className="border-t-4 pt-6" style={{ borderTopColor: school.primaryColor ?? "transparent" }}>
      {school.logoVersion && (
        // eslint-disable-next-line @next/next/no-img-element -- served by the API, not a static asset
        <img src={`/api/public/schools/${school.slug}/logo?v=${school.logoVersion}`} alt={`${school.name} logo`} className="mb-4 h-16 w-16 rounded object-contain" />
      )}
      <h1 className="page-title">{school.name}</h1>
      <p className="mb-6 text-sm text-muted-foreground">Sign in</p>
      <LoginForm school={school.slug} />
    </div>
  );
}
