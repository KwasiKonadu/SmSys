import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";

/** Where this page sits, as "previous page > current page". The last item is the current page. */
export function Breadcrumb({ items }: { items: { label: string; href?: string }[] }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-2 text-sm">
        {items.map((item, i) => (
          <Fragment key={`${item.label}-${i}`}>
            <li>
              {item.href ? (
                <Link href={item.href} className="font-medium text-slate-500 transition-colors hover:text-navy-800">{item.label}</Link>
              ) : (
                <span aria-current="page" className="font-semibold text-slate-800">{item.label}</span>
              )}
            </li>
            {i < items.length - 1 && (
              <li aria-hidden className="text-slate-400"><ChevronRight className="h-3.5 w-3.5" /></li>
            )}
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}
