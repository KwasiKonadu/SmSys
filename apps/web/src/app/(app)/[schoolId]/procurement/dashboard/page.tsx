import { Suspense } from "react";
import { ProcurementDashboard } from "@/components/procurement/dashboard";

export const metadata = { title: "Procurement dashboard · School Management" };

export default function ProcurementDashboardPage(props: PageProps<"/[schoolId]/procurement/dashboard">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><ProcurementDashboard params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}
