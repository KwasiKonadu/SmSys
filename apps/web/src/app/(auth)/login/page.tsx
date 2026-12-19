import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getSession } from "@/lib/server-api";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in · School Management" };

export default function LoginPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-sm">
        <h1 className="mb-6 text-2xl font-semibold">Sign in</h1>
        {/* useSearchParams needs a boundary. */}
        <Suspense>
          <RedirectIfSignedIn />
          <LoginForm />
        </Suspense>
      </div>
    </main>
  );
}

/** Someone who is already signed in has no use for this page. */
async function RedirectIfSignedIn() {
  if (await getSession()) redirect("/");
  return null;
}
