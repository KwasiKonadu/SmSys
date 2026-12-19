import { Suspense } from "react";
import { InvitationPanel } from "./invitation-panel";

export const metadata = { title: "School invitation · School Management" };

export default function InvitationPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-sm">
        <h1 className="mb-6 text-2xl font-semibold">School invitation</h1>
        {/* useSearchParams needs a boundary. */}
        <Suspense>
          <InvitationPanel />
        </Suspense>
      </div>
    </main>
  );
}
