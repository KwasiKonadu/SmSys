import { Suspense } from "react";
import { RequestList } from "@/components/procurement/request-list";

export const metadata = { title: "My requests · School Management" };

export default function RequestsPage(props: PageProps<"/[schoolId]/procurement/requests">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <RequestList view="requests" params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}
