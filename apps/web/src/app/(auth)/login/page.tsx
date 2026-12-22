import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SCHOOL_COOKIE } from "@/lib/school-cookie";
import { getSession } from "@/lib/server-api";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in · School Management" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-sm">
        <h1 className="mb-6 page-title">Sign in</h1>
        {/* useSearchParams needs a boundary. */}
        <Suspense>
          <SendElsewhere searchParams={searchParams} />
          <LoginForm />
        </Suspense>
        <p className="mt-6 text-sm text-muted-foreground">
          School staff sign in on their own school’s page. Its address is on your invitation.
        </p>
      </div>
    </main>
  );
}

/**
 * Someone who is already signed in has no use for this page. Someone sent here from inside a school (their
 * session lapsed, they signed out or changed their password) belongs on that school's page.
 */
async function SendElsewhere({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  if (await getSession()) redirect("/");
  const query = new URLSearchParams(
    Object.entries(await searchParams).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
  const school = (await cookies()).get(SCHOOL_COOKIE)?.value;
  const next = query.get("next");
  const sentFromInside = query.has("reason") || (next !== null && !next.startsWith("/platform"));
  if (school && sentFromInside) redirect(`/${encodeURIComponent(school)}/login?${query}`);
  return null;
}
