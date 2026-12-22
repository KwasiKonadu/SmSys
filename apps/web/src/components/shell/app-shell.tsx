"use client";

// Floating navy sidebar, sticky top bar, workspace and footer.
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { NavItem, type NavLink } from "./nav-item";
import { ShellSlotsProvider, useShellSlots } from "./slots";
import { Logo } from "@/components/ui/logo";

export function AppShell({ links, actions, children }: { links: NavLink[]; actions: React.ReactNode; children: React.ReactNode }) {
  return (
    <ShellSlotsProvider>
      <div className="flex min-h-screen flex-1">
        <Sidebar links={links} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar actions={actions} />
          <div className="flex flex-1 flex-col">{children}</div>
          <footer className="gradient-border-t mt-auto px-4 py-3 text-xs text-muted-foreground md:px-6 print:hidden">
            School Management
          </footer>
        </div>
      </div>
    </ShellSlotsProvider>
  );
}

const KEY = "sidebar-collapsed";
const CHANGED = "sidebar-change";

function subscribe(onChange: () => void) {
  const narrow = window.matchMedia("(max-width: 767px)");
  narrow.addEventListener("change", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    narrow.removeEventListener("change", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

/** Narrow screens start with the icon rail; elsewhere the person's last choice wins. */
function isCollapsed() {
  if (window.matchMedia("(max-width: 767px)").matches) return true;
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function Sidebar({ links }: { links: NavLink[] }) {
  const pathname = usePathname();
  const slots = useShellSlots();
  const collapsed = useSyncExternalStore(subscribe, isCollapsed, () => false);
  // While collapsed, pointing at or tabbing into the rail opens it over the page.
  const [peek, setPeek] = useState(false);
  const expanded = !collapsed || peek;
  const rail = useRef<HTMLElement>(null);

  // Listens on the element itself: React's own events follow the component tree, and the school's links are
  // portalled in from another part of it, so pointing at them would not count as pointing at the sidebar.
  useEffect(() => {
    const element = rail.current;
    if (!element) return;
    const open = () => setPeek(true);
    const close = () => setPeek(false);
    const focusIn = (event: FocusEvent) => (event.target as Element).matches(":focus-visible") && open();
    const focusOut = (event: FocusEvent) => !element.contains(event.relatedTarget as Node | null) && close();
    element.addEventListener("mouseenter", open);
    element.addEventListener("mouseleave", close);
    element.addEventListener("focusin", focusIn);
    element.addEventListener("focusout", focusOut);
    return () => {
      element.removeEventListener("mouseenter", open);
      element.removeEventListener("mouseleave", close);
      element.removeEventListener("focusin", focusIn);
      element.removeEventListener("focusout", focusOut);
    };
  }, []);

  function toggle() {
    setPeek(false);
    try {
      localStorage.setItem(KEY, collapsed ? "0" : "1");
    } catch {
      // Private browsing: the choice is not remembered.
    }
    window.dispatchEvent(new Event(CHANGED));
  }

  const Toggle = collapsed ? ChevronsRight : ChevronsLeft;

  return (
    <div className={`sticky top-0 z-30 h-screen shrink-0 self-start transition-[width] duration-300 print:hidden ${collapsed ? "w-14" : "w-56"}`}>
      <aside
        data-expanded={expanded}
        ref={rail}
        className={`group/sidebar bg-brand absolute inset-y-0 left-0 flex flex-col overflow-hidden border-r border-primary py-3 transition-[width] duration-300 ${
          expanded ? "w-56" : "w-14"
        } ${collapsed && expanded ? "shadow-[4px_0_24px_rgba(8,28,51,0.35)]" : ""}`}
      >
        <div className="flex h-9 shrink-0 items-center gap-2.5 px-2.5">
          {/* The product icon is also the collapse control: pointing at it shows which way it goes. */}
          <button
            type="button"
            onClick={toggle}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            className="group/toggle flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-white/10 text-white ring-1 ring-white/15 outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white"
          >
            <Logo className="h-7 w-7 group-hover/toggle:hidden group-focus-visible/toggle:hidden" />
            <Toggle aria-hidden className="hidden h-4 w-4 group-hover/toggle:block group-focus-visible/toggle:block" />
          </button>
          <span className="flex-1 truncate text-sm font-bold text-white group-data-[expanded=false]/sidebar:hidden">School Management</span>
        </div>
        <div className="mt-4 flex [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2.5">
          <nav aria-label="Main" className="peer flex flex-col gap-0.5 empty:hidden">
            {links.map((link) => (
              <NavItem key={link.href} {...link} current={link.href === "/" ? pathname === "/" : pathname.startsWith(link.href)} />
            ))}
          </nav>
          <div ref={slots?.set.nav} className="border-t border-white/15 pt-3 peer-empty:border-t-0 peer-empty:pt-0 empty:hidden" />
        </div>
      </aside>
    </div>
  );
}

function TopBar({ actions }: { actions: React.ReactNode }) {
  const slots = useShellSlots();
  return (
    <header className="gradient-border-b sticky top-0 z-20 flex flex-col print:hidden">
      <div className="flex min-h-14 flex-wrap items-center gap-3 px-4 py-2 md:px-6">
        <div ref={slots?.set.title} className="peer min-w-0 flex-1 empty:hidden max-sm:order-last max-sm:basis-full" />
        <p className="hidden min-w-0 flex-1 truncate text-lg font-semibold text-navy-900 peer-empty:block">School Management</p>
        <div className="ml-auto flex items-center gap-2">{actions}</div>
      </div>
      {/* Always reserved, so the bar is the same height on every page. */}
      <div ref={slots?.set.tabs} className="flex h-10 shrink-0 items-stretch overflow-x-auto px-4 [scrollbar-width:none] md:px-6" />
    </header>
  );
}
