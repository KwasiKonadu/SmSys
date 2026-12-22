"use client";

import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";

/** A titled panel. Its title folds the content away, which is kept in the page so what was typed in it is not lost. */
export function Section({
  title,
  description,
  actions,
  defaultOpen = true,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** Whether it starts unfolded. */
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const body = useId();
  return (
    <section className="panel">
      <header className={`flex flex-wrap items-start justify-between gap-2 px-4 py-3 ${open ? "border-b border-navy-200" : ""}`}>
        <div className="min-w-0">
          <div className="-ml-1 flex items-center gap-1.5">
            {/* Named by what it does, not by the title, so the title stays the name of the section's own controls. */}
            <button type="button" aria-label={open ? "Collapse section" : "Expand section"} aria-expanded={open} aria-controls={body} onClick={() => setOpen((v) => !v)} className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-primary">
              <ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${open ? "" : "-rotate-90"}`} />
            </button>
            <h2 onClick={() => setOpen((v) => !v)} className="cursor-pointer text-sm font-semibold select-none">
              {title}
            </h2>
          </div>
          {description && <p className="mt-0.5 pl-5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {actions}
      </header>
      <div id={body} hidden={!open} className="p-4">
        {children}
      </div>
    </section>
  );
}

const alertTones = {
  error: "border-rose-200 bg-rose-50 text-rose-800",
  info: "border-navy-200 bg-navy-50 text-accent-foreground",
  warn: "border-amber-200 bg-amber-50 text-amber-900",
  good: "border-emerald-200 bg-emerald-50 text-emerald-900",
};

export function Alert({
  tone = "info",
  children,
  role,
}: {
  tone?: keyof typeof alertTones;
  children: React.ReactNode;
  role?: "alert" | "status";
}) {
  return (
    <div role={role ?? (tone === "error" ? "alert" : "status")} className={`rounded-lg border px-3 py-2 text-sm ${alertTones[tone]}`}>
      {children}
    </div>
  );
}
