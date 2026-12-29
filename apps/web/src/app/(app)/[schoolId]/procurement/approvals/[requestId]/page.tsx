import { Suspense } from "react";
import { RequestView } from "@/components/procurement/request-view";

export const metadata = { title: "Review request · School Management" };

export default function ReviewRequestPage(props: PageProps<"/[schoolId]/procurement/approvals/[requestId]">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <RequestView params={props.params} from="approvals" />
      </Suspense>
    </main>
  );
}
