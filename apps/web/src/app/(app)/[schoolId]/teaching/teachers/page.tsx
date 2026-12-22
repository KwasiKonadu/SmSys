import { Suspense } from "react";
import { TeachingContent } from "@/components/staff/teaching-page";

export const metadata = { title: "Teaching · Teachers · School Management" };

export default function TeachingTeachersPage(props: PageProps<"/[schoolId]/teaching/teachers">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <TeachingContent tab="teachers" params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}
