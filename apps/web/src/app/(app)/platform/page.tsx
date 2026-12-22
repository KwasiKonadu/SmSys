import { Suspense } from "react";
import { SchoolsOverview } from "@/components/platform/schools-overview";

export const metadata = { title: "Schools · School Management" };

export default function PlatformSchoolsPage({ searchParams }: PageProps<"/platform">) {
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <Front searchParams={searchParams} />
    </Suspense>
  );
}

async function Front({ searchParams }: { searchParams: PageProps<"/platform">["searchParams"] }) {
  const { q, page, status } = await searchParams;
  return (
    <SchoolsOverview q={typeof q === "string" ? q.slice(0, 100) : ""} status={typeof status === "string" ? status : ""} page={Math.max(1, Number(page) || 1)} />
  );
}
