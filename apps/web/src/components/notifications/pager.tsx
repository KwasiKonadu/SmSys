import Link from "next/link";

export function Pager({ page, pageSize, total, href }: { page: number; pageSize: number; total: number; href: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center gap-4 pt-3 text-sm">
      {page > 1 ? <Link className="underline" href={href(page - 1)}>Previous</Link> : <span className="text-foreground/40">Previous</span>}
      <span>Page {page} of {pages}</span>
      {page < pages ? <Link className="underline" href={href(page + 1)}>Next</Link> : <span className="text-foreground/40">Next</span>}
    </nav>
  );
}
