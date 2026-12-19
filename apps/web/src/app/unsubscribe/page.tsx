import { Suspense } from "react";
import { UnsubscribeButton } from "@/components/notifications/unsubscribe-button";
import { Alert } from "@/components/ui/section";

export const metadata = { title: "Unsubscribe · School Management", referrer: "no-referrer" };

const API_URL = process.env.API_URL ?? "http://localhost:4000";

/** Reached from an email, without signing in. Opening the page changes nothing: mail scanners follow links. */
export default function UnsubscribePage(props: PageProps<"/unsubscribe">) {
  return (
    <main className="mx-auto w-full max-w-md flex-1 p-8">
      <h1 className="mb-4 text-2xl font-semibold">Email preferences</h1>
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content search={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ search }: { search: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await search;
  const response = typeof token === "string" && token ? await fetch(`${API_URL}/unsubscribe/${encodeURIComponent(token)}`, { cache: "no-store" }) : null;
  if (!response?.ok) return <Alert tone="warn">This link is not valid or has expired. Contact the school to change what you receive.</Alert>;
  const { school } = (await response.json()) as { school: string };
  return <UnsubscribeButton token={token as string} school={school} />;
}
