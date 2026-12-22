import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

/** The bar under a list: what is shown, and the previous and next pages. */
export function Pager({ page, pageSize, total, href, noun }: { page: number; pageSize: number; total: number; href: (page: number) => string; /** said when the list is empty, as in "0 students" */ noun?: string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <nav aria-label="Pages" className="panel flex min-h-11.5 flex-wrap items-center justify-between gap-3 py-1.5 pl-4 pr-1.5 text-xs text-muted-foreground">
      <p>{total === 0 ? `0 ${noun ?? "results"}` : `Showing ${from}–${to} of ${total}`}</p>
      <div className="flex items-center gap-2">
        <Arrow label="Previous page" to={page > 1 ? href(page - 1) : null}><ChevronLeft aria-hidden className="h-4 w-4" /></Arrow>
        <span className="min-w-20 text-center font-medium">Page {page} of {pages}</span>
        <Arrow label="Next page" to={page < pages ? href(page + 1) : null}><ChevronRight aria-hidden className="h-4 w-4" /></Arrow>
      </div>
    </nav>
  );
}

function Arrow({ label, to, children }: { label: string; to: string | null; children: React.ReactNode }) {
  const box = "btn btn-outline h-8 w-8 px-0";
  return to ? (
    <Link href={to} aria-label={label} title={label} className={box}>{children}</Link>
  ) : (
    <span aria-hidden className={`${box} opacity-50`}>{children}</span>
  );
}
