"use client";

import { ListChecks, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { accountItem } from "@/components/shell/account-menu";

/** A school's own entries in the account menu: its setup checklist and its settings. */
export function SchoolAccountLinks({ base, settings }: { base: string; settings: boolean }) {
  const pathname = usePathname();
  return (
    <>
      <Link href={`${base}?setup`} className={accountItem} aria-current={pathname === base ? "page" : undefined}>
        <ListChecks aria-hidden className="h-4 w-4" />
        Setup
      </Link>
      {settings && (
        <Link href={`${base}/settings`} className={accountItem} aria-current={pathname === `${base}/settings` ? "page" : undefined}>
          <Settings aria-hidden className="h-4 w-4" />
          Settings
        </Link>
      )}
    </>
  );
}
