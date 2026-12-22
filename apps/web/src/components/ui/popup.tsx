"use client";

import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";

/** A button that opens a form in a pop-up. The form is made afresh each time, and is given the way to close it. */
export function Popup({
  trigger,
  title,
  description,
  children,
  variant = "primary",
  small,
  label,
}: {
  trigger: ReactNode;
  title: string;
  description?: string;
  children: (close: () => void) => ReactNode;
  variant?: "primary" | "secondary";
  /** A compact button, for a row of a table. */
  small?: boolean;
  /** Names the button when its text alone would not say what it opens, such as "Edit" in a table. */
  label?: string;
}) {
  const id = useId();
  // Held as state, not a ref, because the way to close it is handed to the form while rendering.
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const [opened, setOpened] = useState(0);
  const close = () => dialog?.close();

  return (
    <>
      <Button type="button" variant={variant} aria-label={label} className={small ? "h-8 px-3" : undefined} onClick={() => (setOpened((n) => n + 1), dialog?.showModal())}>
        {trigger}
      </Button>
      <dialog ref={setDialog} aria-labelledby={id} onClose={() => setOpened(0)} className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl border border-navy-200 bg-background p-5 text-left text-foreground shadow-xl backdrop:bg-black/40">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 id={id} className="text-lg font-semibold">{title}</h2>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
          </div>
          <Button type="button" variant="secondary" className="h-8 px-3" onClick={close}>
            Close
          </Button>
        </div>
        {opened > 0 && <div key={opened} className="flex flex-col gap-4">{children(close)}</div>}
      </dialog>
    </>
  );
}
