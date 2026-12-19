import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { getSession } from "@/lib/server-api";
import type { PublicSchool } from "@/lib/types";
import { LoginForm } from "../../login/login-form";

export const metadata = { title: "Sign in · School Management" };

const API_URL = process.env.API_URL ?? "http://localhost:4000";

/** One school's sign-in page, at /<slug>/login. It says which school; access is still decided by membership. */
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
  if (await getSession()) redirect(`/${school.slug}`);

  return (
    <div className="border-t-4 pt-6" style={{ borderTopColor: school.primaryColor ?? "transparent" }}>
      {school.logoVersion && (
        // eslint-disable-next-line @next/next/no-img-element -- served by the API, not a static asset
        <img src={`/api/public/schools/${school.slug}/logo?v=${school.logoVersion}`} alt={`${school.name} logo`} className="mb-4 h-16 w-16 rounded object-contain" />
      )}
      <h1 className="text-2xl font-semibold">{school.name}</h1>
      <p className="mb-6 text-sm text-foreground/70">Sign in</p>
      <LoginForm school={school.slug} />
    </div>
  );
}
