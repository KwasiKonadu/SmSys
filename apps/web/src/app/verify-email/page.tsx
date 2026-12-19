import { VerifyPanel } from "./verify-panel";

export const metadata = { title: "Verify your email · School Management" };

export default function VerifyEmailPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-sm">
        <h1 className="mb-6 text-2xl font-semibold">Verify your email address</h1>
        <VerifyPanel />
      </div>
    </main>
  );
}
