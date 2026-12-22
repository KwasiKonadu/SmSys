"use client";

import { type ReactNode, useId, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";

/**
 * A button that opens a form in a panel down the right. The heading stays at the top, the content scrolls, and
 * a PanelFooter stays at the bottom. The content is made afresh each time: it is given the way to close the
 * panel, and the way to start over.
 */
export function SidePanel({ trigger, title, description, portal, children }: { trigger: ReactNode; title: string; description?: string; /** for a button that sits inside a form, such as a toolbar: forms cannot be nested */ portal?: boolean; children: (close: () => void, restart: () => void) => ReactNode }) {
  const id = useId();
  // Held as state, not a ref, because the ways to close and restart are handed to the content while rendering.
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const [opened, setOpened] = useState(0);
  // Otherwise the panel stays where the button is. On the body it would come after pages Next keeps hidden, and a
  // label would then find their field of the same id instead of its own.
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);
  const close = () => dialog?.close();
  const restart = () => setOpened((n) => n + 1);

  const panel = (
    <dialog ref={setDialog} aria-labelledby={id} className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-2xl overflow-hidden border-l border-navy-200 bg-background text-left text-foreground backdrop:bg-black/40">
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-navy-200 px-6 py-4">
          <div>
            <h2 id={id} className="text-lg font-semibold">{title}</h2>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
          </div>
          <Button type="button" variant="secondary" className="h-8 px-3" onClick={close}>
            Close
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-5">
          {opened > 0 && <div key={opened} className="flex min-h-full flex-col gap-4">{children(close, restart)}</div>}
        </div>
      </div>
    </dialog>
  );

  return (
    <>
      <Button type="button" data-panel-trigger onClick={() => (restart(), dialog?.showModal())}>
        {trigger}
      </Button>
      {portal ? mounted && createPortal(panel, document.body) : panel}
    </>
  );
}

/**
 * The buttons of a form in a side panel: they stay at the bottom while the form scrolls above them. Put it last
 * in a form that is a flex column and takes the height left over (`flex-1`).
 */
export function PanelFooter({ children }: { children: ReactNode }) {
  return <div className="sticky bottom-0 z-10 -mx-6 mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-navy-200 bg-background px-6 py-3">{children}</div>;
}
