import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getSession } from "@/lib/server-api";
import { RegisterForm } from "./register-form";

export const metadata = { title: "Register a school · School Management" };

export default function RegisterPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold">Register your school</h1>
        <p className="mb-6 mt-1 text-sm text-foreground/70">
          First create an account. You will then enter your school&apos;s details and upload its
          documents. The platform team reviews every registration before a school is approved.
        </p>
        <Suspense>
          <RedirectIfSignedIn />
          <RegisterForm />
        </Suspense>
      </div>
    </main>
  );
}

async function RedirectIfSignedIn() {
  if (await getSession()) redirect("/registrations");
  return null;
}
