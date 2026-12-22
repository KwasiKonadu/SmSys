import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AccountPanel, type Transfer } from "@/components/account/account-panel";
import { getAccess, getSession, serverGet } from "@/lib/server-api";

export const metadata = { title: "Your account · School Management" };

export default function AccountPage() {
  return (
    <main className="page">
      <h1 className="mb-6 page-title">Your account</h1>
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content />
      </Suspense>
    </main>
  );
}

async function Content() {
  const [session, access, transfers] = await Promise.all([getSession(), getAccess(), serverGet<{ items: Transfer[] }>("/admin-transfers")]);
  if (!session) redirect("/login?reason=expired");
  return <AccountPanel email={session.user.email} verified={!!session.user.emailVerifiedAt} transfers={transfers.status === "ok" ? transfers.data.items : []} school={access?.schools[0]?.school} />;
}
