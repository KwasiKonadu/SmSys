import { Suspense } from "react";
import { RequestView } from "@/components/procurement/request-view";

export const metadata = { title: "Procurement request · School Management" };

export default function RequestPage(props: PageProps<"/[schoolId]/procurement/requests/[requestId]">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <RequestView params={props.params} from="requests" />
      </Suspense>
    </main>
  );
}
