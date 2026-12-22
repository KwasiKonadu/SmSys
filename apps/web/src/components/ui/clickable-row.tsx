"use client";

import { useRouter } from "next/navigation";
import type { MouseEvent } from "react";

/**
 * A table row that opens a page when clicked. Clicks on the row's own links, buttons and dialogs are left to
 * them, as is selecting text. Keep a link to the page inside the row, for the keyboard.
 */
export function ClickableRow({ href, className = "", children }: { href?: string; className?: string; children: React.ReactNode }) {
  const router = useRouter();

  function open(event: MouseEvent<HTMLTableRowElement>) {
    if ((event.target as Element).closest("a, button, input, dialog, [popover]") || window.getSelection()?.toString()) return;
    if (!href) return;
    if (event.metaKey || event.ctrlKey) window.open(href, "_blank", "noopener");
    else router.push(href);
  }

  return (
    <tr onClick={open} className={`${className} ${href ? "cursor-pointer" : ""}`}>
      {children}
    </tr>
  );
}
