import { Suspense } from "react";
import { RequestView } from "@/components/procurement/request-view";

export const metadata = { title: "Request · School Management" };

export default function AnyRequestPage(props: PageProps<"/[schoolId]/procurement/all/[requestId]">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <RequestView params={props.params} from="all" />
      </Suspense>
    </main>
  );
}
