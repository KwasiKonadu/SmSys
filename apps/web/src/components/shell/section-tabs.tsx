"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { ShellPortal } from "./slots";

// A page whose address sits under one section but belongs to another, and the section it belongs to.
let claim: { path: string; href: string } | null = null;
const listeners = new Set<() => void>();
const setClaim = (next: typeof claim) => {
  claim = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Rendered by a page to underline the section it belongs to, when its address says otherwise. */
export function CurrentSection({ href }: { href: string }) {
  const path = usePathname();
  useEffect(() => {
    setClaim({ path, href });
    return () => setClaim(null);
  }, [path, href]);
  return null;
}

/** The sections of an area, as tabs in the top bar, underlining the one that is open. */
export function SectionTabs({ label, links }: { label: string; links: { href: string; label: string }[] }) {
  const pathname = usePathname();
  const claimed = useSyncExternalStore(subscribe, () => claim, () => null);
  // The longest match wins, so a detail page keeps its section underlined.
  const current =
    (claimed?.path === pathname ? links.find((l) => l.href === claimed.href) : undefined) ??
    links.filter((l) => pathname === l.href || pathname.startsWith(`${l.href}/`)).sort((a, b) => b.href.length - a.href.length)[0];
  return (
    <ShellPortal to="tabs">
      <nav aria-label={label} className="section-tabs">
        {links.map((l) => (
          <Link key={l.href} href={l.href} aria-current={l === current ? "page" : undefined}>
            {l.label}
          </Link>
        ))}
      </nav>
    </ShellPortal>
  );
}
