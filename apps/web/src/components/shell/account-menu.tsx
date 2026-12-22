"use client";

import { ChevronDown, LogOut, UserCog } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useShellSlots } from "./slots";

export const accountItem = "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left font-medium hover:bg-navy-50 aria-[current=page]:bg-navy-50 aria-[current=page]:text-navy-800";

/**
 * The signed-in person's menu in the top bar. A school adds its own entries through the "account" slot, so the
 * menu's contents stay in the page while it is closed.
 */
export function AccountMenu({ name, csrfToken }: { name: string; csrfToken: string }) {
  const router = useRouter();
  const slots = useShellSlots();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase();

  // Following a link leaves the menu behind. A native listener, because a school's links are rendered through a
  // portal: React would report their clicks to the school's layout, not to this menu.
  useEffect(() => {
    const box = menu.current;
    if (!box) return;
    const close = (event: Event) => {
      if ((event.target as Element).closest("a")) box.hidePopover();
    };
    box.addEventListener("click", close);
    return () => box.removeEventListener("click", close);
  }, []);

  function place() {
    const at = trigger.current?.getBoundingClientRect();
    if (!at || !menu.current) return;
    menu.current.style.top = `${at.bottom + 6}px`;
    menu.current.style.right = `${document.documentElement.clientWidth - at.right}px`;
  }

  async function signOut() {
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST", headers: { "X-CSRF-Token": csrfToken } });
      // 401 means the session had already ended, which is the goal anyway.
      if (response.ok || response.status === 401) {
        router.replace("/login?reason=signed-out");
        router.refresh();
        return;
      }
    } catch {
      // Network failure: fall through to the message below.
    }
    setFailed(true);
    setPending(false);
  }

  return (
    <>
      <button ref={trigger} type="button" popoverTarget="account-menu" onClick={place} aria-label="Account menu" className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 hover:bg-navy-50">
        <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-full bg-navy-800 text-xs font-semibold text-white">{initials}</span>
        <span className="max-w-48 truncate text-sm font-semibold max-md:hidden">{name}</span>
        <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground" />
      </button>
      <div
        ref={menu}
        id="account-menu"
        popover="auto"
        className="fixed inset-auto left-auto m-0 w-56 rounded-lg border border-border bg-white p-1 text-sm text-foreground shadow-lg"
      >
        <p className="truncate border-b border-navy-100 px-2.5 pb-2 pt-1.5 text-xs text-muted-foreground">{name}</p>
        <div ref={slots?.set.account} className="empty:hidden [&:not(:empty)]:border-b [&:not(:empty)]:border-navy-100 [&:not(:empty)]:py-1" />
        <Link href="/account" className={`${accountItem} mt-1`}>
          <UserCog aria-hidden className="h-4 w-4" />
          My account
        </Link>
        <button type="button" onClick={signOut} disabled={pending} className={accountItem}>
          <LogOut aria-hidden className="h-4 w-4" />
          {pending ? "Signing out…" : "Sign out"}
        </button>
        {failed && (
          <p role="alert" className="px-2.5 py-1 text-xs text-destructive">
            Could not sign out. Try again.
          </p>
        )}
      </div>
    </>
  );
}
