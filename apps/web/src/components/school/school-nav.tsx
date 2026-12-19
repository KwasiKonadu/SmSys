"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function SchoolNav({ base, links }: { base: string; links: { href: string; label: string }[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label="School" className="flex flex-wrap gap-1 border-b border-foreground/10 px-6 text-sm">
      {links.map(({ href, label }) => {
        const target = `${base}${href}`;
        const current = href === "" ? pathname === base : pathname.startsWith(target);
        return (
          <Link
            key={label}
            href={target}
            aria-current={current ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 ${current ? "border-foreground font-medium" : "border-transparent text-foreground/70 hover:text-foreground"}`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
