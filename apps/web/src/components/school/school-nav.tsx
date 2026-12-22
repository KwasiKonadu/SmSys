"use client";

import { usePathname } from "next/navigation";
import { NavItem, type NavLink } from "@/components/shell/nav-item";

/** `covers` names other paths an entry stands for, so it stays highlighted on them. */
export function SchoolNav({ base, groups }: { base: string; groups: (NavLink & { covers?: string[] })[][] }) {
  const pathname = usePathname();
  // Where two entries cover a page, such as Fees and Reporting for fee reports, the closer one is highlighted.
  const depth = (href: string, covers?: string[]) =>
    Math.max(0, ...(covers ?? [href]).map((path) => (pathname === `${base}${path}` || pathname.startsWith(`${base}${path}/`) ? path.length : 0)));
  const deepest = Math.max(...groups.flat().map((l) => depth(l.href, l.covers)));

  return (
    <nav aria-label="School" className="flex flex-col">
      {groups.map((links) => (
        <div key={links[0]!.label} className="flex flex-col gap-0.5 border-white/15 [&+&]:mt-2 [&+&]:border-t [&+&]:pt-2">
          {links.map(({ href, label, icon, covers }) => {
            const target = `${base}${href}`;
            const current = href === "" && !covers ? pathname === base : deepest > 0 && depth(href, covers) === deepest;
            return <NavItem key={label} href={target} label={label} icon={icon} current={current} />;
          })}
        </div>
      ))}
    </nav>
  );
}
