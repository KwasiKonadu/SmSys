import { LayoutGrid, SlidersHorizontal, Table2 } from "lucide-react";
import Link from "next/link";

/** The less used filters, behind one button so the toolbar stays on one row. */
export function MoreFilters({ active, children }: { active: number; children: React.ReactNode }) {
  return (
    <details className="toolbar-more">
      <summary className="btn btn-outline">
        <SlidersHorizontal aria-hidden className="h-4 w-4" />
        Filters
        {active > 0 && <span className="rounded-full bg-navy-800 px-1.5 text-[10px] font-bold text-white">{active}</span>}
      </summary>
      <div>{children}</div>
    </details>
  );
}

/** Switches a list between a table and cards. */
export function ViewToggle({ grid, href }: { grid: boolean; href: (view: "table" | "grid") => string }) {
  return (
    <div role="group" aria-label="Change view" className="inline-flex h-8 items-center rounded-lg bg-muted p-0.5">
      {([["table", "Table view", Table2], ["grid", "Grid view", LayoutGrid]] as const).map(([view, label, Icon]) => {
        const current = (view === "grid") === grid;
        return (
          <Link key={view} href={href(view)} aria-label={label} title={label} aria-current={current ? "true" : undefined} className={`flex h-7 w-9 items-center justify-center rounded-md ${current ? "bg-white text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
            <Icon aria-hidden className="h-4 w-4" />
          </Link>
        );
      })}
    </div>
  );
}
