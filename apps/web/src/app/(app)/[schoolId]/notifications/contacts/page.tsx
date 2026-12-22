import { ToolbarControls } from "@/components/shell/toolbar";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ContactsEditor } from "@/components/notifications/contacts-editor";
import { Pager } from "@/components/ui/pager";
import type { Contact } from "@/components/notifications/types";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Contact preferences · School Management" };

export default function ContactsPage(props: PageProps<"/[schoolId]/notifications/contacts">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} search={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, search }: { params: Promise<{ schoolId: string }>; search: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ schoolId }, q] = await Promise.all([params, search]);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.notifications.preferences.manage")) return <Alert tone="warn">You do not have access to contact preferences.</Alert>;
  const query = new URLSearchParams({ kind: q.kind === "STAFF" ? "STAFF" : "PERSON" });
  if (typeof q.search === "string" && q.search) query.set("search", q.search);
  const page = Math.max(1, Number(q.page) || 1);
  const result = await serverGet<{ items: Contact[]; total: number; page: number; pageSize: number }>(`/schools/${schoolId}/notifications/contacts?${query}&page=${page}&pageSize=20`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") notFound();
  const { data } = result;
  const base = `/schools/${schoolId}/notifications/contacts`;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">Contact preferences</h1>
        <p className="mt-1 text-sm text-muted-foreground">Email and SMS choices of guardians, students and staff without accounts. An opt-out applies whatever your notification rules say.</p>
      </div>
      <form method="get" action={base} aria-label="Find contacts" className="data-toolbar">
        <TextField id="search" name="search" label="Name" placeholder="Search by name" defaultValue={query.get("search") ?? ""} />
        <SelectField id="kind" name="kind" label="Who" options={{ PERSON: "Guardians and students", STAFF: "Staff without accounts" }} defaultValue={query.get("kind")!} />
        <div><Button type="submit" variant="secondary">Search</Button></div>
      <ToolbarControls />
</form>
      {data.items.length === 0 ? <p className="text-sm text-muted-foreground">No contacts match.</p> : <ContactsEditor key={`${query}&${page}`} schoolId={schoolId} contacts={data.items} />}
      {data.total > data.pageSize && <Pager page={data.page} pageSize={data.pageSize} total={data.total} href={(p) => `${base}?${query}&page=${p}`} />}
    </div>
  );
}
