import { Suspense } from "react";
import { TeachingContent } from "@/components/staff/teaching-page";

export const metadata = { title: "Teaching · Courses · School Management" };

export default function TeachingCoursesPage(props: PageProps<"/[schoolId]/teaching/courses">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <TeachingContent tab="courses" params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}
