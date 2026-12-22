import { Suspense } from "react";
import { TeachingContent } from "@/components/staff/teaching-page";

export const metadata = { title: "Teaching · School Management" };

export default function TeachingPage(props: PageProps<"/[schoolId]/teaching">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <TeachingContent tab="classes" params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}
