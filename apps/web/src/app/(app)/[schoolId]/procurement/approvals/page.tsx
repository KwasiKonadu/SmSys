import { Suspense } from "react";
import { RequestList } from "@/components/procurement/request-list";

export const metadata = { title: "Approvals · School Management" };

export default function ApprovalsPage(props: PageProps<"/[schoolId]/procurement/approvals">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <RequestList view="approvals" params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}
