"use client";

import { Button } from "@/components/ui/button";

/** Opens the print dialog, where "Save as PDF" downloads the page. The title becomes the saved file's name. */
export function PrintButton({ label = "Print receipt", title }: { label?: string; title?: string }) {
  function print() {
    const before = document.title;
    if (title) document.title = title;
    window.addEventListener("afterprint", () => { document.title = before; }, { once: true });
    window.print();
  }
  return <Button variant="secondary" className="print:hidden" onClick={print}>{label}</Button>;
}
