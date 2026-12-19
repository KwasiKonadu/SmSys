import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { type AssignableRole, type Member, MembersManager, type PendingInvitation } from "@/components/school/members-manager";
import { AdminTransfer, type TransferView } from "@/components/school/admin-transfer";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "People & access · School Management" };

export default function MembersPage(props: PageProps<"/[schoolId]/members">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  const canManage = can.has("school.members.manage");
  const [members, roles, pending, me, transfer] = await Promise.all([
    serverGet<Member[]>(`/schools/${schoolId}/members`),
    canManage ? serverGet<{ items: AssignableRole[] }>(`/schools/${schoolId}/member-roles`) : null,
    canManage ? serverGet<{ items: PendingInvitation[] }>(`/schools/${schoolId}/member-invitations`) : null,
    serverGet<{ user: { id: string } }>("/auth/me"),
    canManage ? serverGet<TransferView>(`/schools/${schoolId}/admin-transfer`) : null,
  ]);
  if (members.status === "unauthenticated") redirect("/login?reason=expired");
  if (members.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s members.</Alert>;
  if (members.status !== "ok") notFound();
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">People &amp; access</h1>
        <p className="mt-1 text-sm text-foreground/70">Who can sign in to this school, and what each of them may do.</p>
      </div>
      <MembersManager
        schoolId={schoolId}
        members={members.data}
        roles={roles?.status === "ok" ? roles.data.items : []}
        pending={pending?.status === "ok" ? pending.data.items : []}
        myUserId={me.status === "ok" ? me.data.user.id : ""}
        canManage={canManage}
      />
      {transfer?.status === "ok" && transfer.data.youArePrimaryAdministrator && <AdminTransfer path={`/schools/${schoolId}/admin-transfer`} view={transfer.data} />}
    </div>
  );
}
