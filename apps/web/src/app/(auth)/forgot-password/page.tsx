import Link from "next/link";
import { Suspense } from "react";
import { ForgotForm } from "./forgot-form";

export const metadata = { title: "Forgot password · School Management" };

export default function ForgotPasswordPage({ searchParams }: PageProps<"/forgot-password">) {
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-sm">
        <h1 className="mb-6 page-title">Forgot your password?</h1>
        <Suspense fallback={<p className="text-sm">Loading…</p>}>
          <Content searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

/** `?school=` says whose account the address means; without it, one that belongs to no school. */
async function Content({ searchParams }: { searchParams: PageProps<"/forgot-password">["searchParams"] }) {
  const { school: value } = await searchParams;
  const school = typeof value === "string" && /^[a-z0-9-]+$/.test(value) ? value : undefined;
  return (
    <>
      <ForgotForm school={school} />
      <p className="mt-6 text-sm">
        <Link href={school ? `/${school}/login` : "/login"} className="link">
          Back to sign in
        </Link>
      </p>
    </>
  );
}
