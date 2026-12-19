import Link from "next/link";
import { ResetForm } from "./reset-form";

export const metadata = { title: "Choose a new password · School Management" };

export default function ResetPasswordPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-sm">
        <h1 className="mb-6 text-2xl font-semibold">Choose a new password</h1>
        <ResetForm />
        <p className="mt-6 text-sm">
          <Link href="/login" className="underline">
            Back to sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
