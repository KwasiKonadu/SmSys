import { redirect } from "next/navigation";
import { Suspense } from "react";

/** Results are on the score sheet; an earlier link or bookmark is sent there. */
export default function ResultsPage(props: PageProps<"/[schoolId]/exams/[examId]/results">) {
  return (
    <Suspense>
      <Forward params={props.params} searchParams={props.searchParams} />
    </Suspense>
  );
}

async function Forward({ params, searchParams }: { params: Promise<{ schoolId: string; examId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<never> {
  const { schoolId, examId } = await params;
  const raw = await searchParams;
  const query = new URLSearchParams(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"));
  redirect(`/${schoolId}/exams/${examId}/sheet?${query}`);
}
