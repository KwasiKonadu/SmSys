import { Suspense } from "react";
import { RequestList } from "@/components/procurement/request-list";

export const metadata = { title: "All requests · School Management" };

export default function AllRequestsPage(props: PageProps<"/[schoolId]/procurement/all">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <RequestList view="all" params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}
