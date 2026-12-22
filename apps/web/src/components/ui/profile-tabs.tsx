"use client";

import { type KeyboardEvent, useId, useState } from "react";

export interface ProfileTab {
  key: string;
  label: string;
  icon: React.ReactNode;
  content: React.ReactNode;
}

/**
 * A profile: its summary card with tabs along the bottom, then the open tab. Every tab stays mounted, so what
 * was typed or shown in one is still there on the way back. `notice` sits above the tabs' content, whichever
 * is open.
 */
export function ProfileTabs({ summary, notice, tabs, label }: { summary: React.ReactNode; notice?: React.ReactNode; tabs: ProfileTab[]; label: string }) {
  const id = useId();
  const [open, setOpen] = useState(tabs[0]?.key);
  // A tab can go away, such as editing once a registration is approved.
  const current = tabs.some((t) => t.key === open) ? open : tabs[0]?.key;

  function move(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const next = tabs[(tabs.findIndex((t) => t.key === current) + step + tabs.length) % tabs.length];
    setOpen(next.key);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next.key}"]`)?.focus();
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="panel overflow-hidden">
        {summary}
        <div role="tablist" aria-label={label} onKeyDown={move} className="flex gap-1 overflow-x-auto border-t border-navy-100 px-3 md:px-5">
          {tabs.map((t) => {
            const selected = t.key === current;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                id={`${id}-${t.key}-tab`}
                data-tab={t.key}
                aria-selected={selected}
                aria-controls={`${id}-${t.key}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setOpen(t.key)}
                className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold ${selected ? "border-navy-800 text-navy-800" : "border-transparent text-muted-foreground hover:text-navy-800"}`}
              >
                {t.icon}
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {notice}

      {tabs.map((t) => (
        <div key={t.key} role="tabpanel" id={`${id}-${t.key}`} aria-labelledby={`${id}-${t.key}-tab`} hidden={t.key !== current}>
          <div className="flex flex-col gap-4">{t.content}</div>
        </div>
      ))}
    </div>
  );
}
