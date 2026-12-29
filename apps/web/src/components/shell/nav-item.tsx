"use client";

import {
  ArrowRightLeft, BadgeCheck, BarChart3, Bell, BookOpen, Briefcase, Building2, CalendarCheck, CalendarDays,
  ClipboardList, FileBarChart, FileCheck, FileSpreadsheet, GraduationCap, History, Home, LayoutDashboard,
  ListChecks, type LucideIcon, MessageSquare, Network, Package, Settings, SlidersHorizontal, ShieldCheck, UserCog, Users, Wallet,
} from "lucide-react";
import Link from "next/link";

const ICONS = {
  home: Home, platform: ShieldCheck, schools: Building2, registrations: FileCheck, account: UserCog, bell: Bell,
  setup: ListChecks, dashboard: LayoutDashboard, reporting: BarChart3, settings: Settings, years: CalendarDays,
  structure: Network, subjects: BookOpen, students: GraduationCap, progression: ArrowRightLeft,
  studentReports: FileBarChart, fees: Wallet, attendance: CalendarCheck, exams: ClipboardList, staff: Users,
  departments: Briefcase, teaching: BadgeCheck, staffReports: FileBarChart, messaging: MessageSquare,
  management: SlidersHorizontal, procurement: Package, data: FileSpreadsheet, members: Users, history: History,
} satisfies Record<string, LucideIcon>;

export type NavIcon = keyof typeof ICONS;
export interface NavLink {
  href: string;
  label: string;
  icon: NavIcon;
}

/** One sidebar entry. When the sidebar is narrow only the icon shows; the name stays for screen readers. */
export function NavItem({ href, label, icon, current }: NavLink & { current: boolean }) {
  const Icon = ICONS[icon];
  return (
    <Link
      href={href}
      title={label}
      aria-current={current ? "page" : undefined}
      className={`flex h-9 shrink-0 items-center gap-3 rounded-lg px-2.5 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white ${
        current ? "bg-white font-semibold text-navy-800 shadow-[0_2px_10px_rgba(8,28,51,0.35)]" : "text-slate-200/85 hover:bg-white/10 hover:text-white"
      }`}
    >
      <Icon aria-hidden className="h-4.5 w-4.5 shrink-0" />
      <span className="truncate group-data-[expanded=false]/sidebar:sr-only">{label}</span>
    </Link>
  );
}
