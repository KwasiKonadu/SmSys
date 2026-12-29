import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { InboxList } from "@/components/notifications/inbox-list";
import { Pager } from "@/components/ui/pager";
import type { Inbox } from "@/components/notifications/types";
import { Alert } from "@/components/ui/section";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Notifications · School Management" };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default function NotificationsPage(props: PageProps<"/notifications">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content search={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ search }: { search: Search }) {
  const q = await search;
  const unread = q.unread === "true" || q.unread === "false" ? q.unread : undefined;
  const page = Math.max(1, Number(q.page) || 1);
  const topic = q.topic === "procurement" ? q.topic : undefined;
  const query = (p: number, filter = unread, about = topic) => `?page=${p}${filter ? `&unread=${filter}` : ""}${about ? `&topic=${about}` : ""}`;
  const result = await serverGet<Inbox>(`/me/notifications${query(page)}&pageSize=20`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") return <Alert tone="error">Your notifications could not be loaded.</Alert>;
  const { data } = result;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="page-title">Notifications</h1>
        <Link className="text-sm link" href="/notifications/preferences">Devices</Link>
      </div>
      <nav aria-label="Filter" className="flex gap-4 text-sm">
        {([["All", undefined], ["Unread", "true"], ["Read", "false"]] as const).map(([label, value]) => (
          <Link key={label} href={`/notifications${query(1, value) }`} aria-current={unread === value ? "page" : undefined} className={unread === value ? "font-semibold" : "underline"}>{label}</Link>
        ))}
        <Link href={`/notifications${query(1, unread, topic ? undefined : "procurement")}`} aria-current={topic ? "true" : undefined} className={topic ? "font-semibold" : "underline"}>Procurement only</Link>
      </nav>
      <InboxList items={data.items} unread={data.unread} />
      {data.total > data.pageSize && <Pager page={data.page} pageSize={data.pageSize} total={data.total} href={(p) => `/notifications${query(p)}`} />}
    </div>
  );
}
