"use client";

import { usePathname } from "next/navigation";
import { SectionTabs } from "@/components/shell/section-tabs";

export interface SchoolArea {
  /** The area's path under the school, such as "/fees", or "" when its tabs are separate paths. */
  path: string;
  label: string;
  tabs: { href: string; label: string; show: boolean }[];
}

/** The tabs of whichever area of the school is open. An area with a single section has none. */
export function SchoolTabs({ base, areas }: { base: string; areas: SchoolArea[] }) {
  const pathname = usePathname();
  const under = (path: string) => pathname === `${base}${path}` || pathname.startsWith(`${base}${path}/`);
  const area = areas.find((a) => (a.path ? under(a.path) : a.tabs.some((t) => under(t.href))));
  const links = area?.tabs.filter((t) => t.show).map((t) => ({ label: t.label, href: `${base}${area.path}${t.href}` })) ?? [];
  return area && links.length > 1 ? <SectionTabs label={area.label} links={links} /> : null;
}
