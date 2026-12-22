"use client";

import { KeyRound, MoreVertical, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useId, useRef, useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";

interface Props {
  schoolId: string;
  school: string;
  slug: string;
  canChangeAddress: boolean;
  /** An administrator who has not taken up their invitation, and may be sent a new link. */
  invite?: { name: string; email: string };
}

const item = "flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left hover:bg-navy-50";

/** The menu at the end of a school's row, and the dialog each choice opens. */
export function SchoolActions({ schoolId, school, slug, canChangeAddress, invite }: Props) {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [task, setTask] = useState<"address" | "invite" | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // The menu is a popover, so the table's scrolling frame cannot clip it. It is placed by its button, before it
  // opens: below it, or above when the button is near the bottom of the window.
  function place() {
    const at = trigger.current?.getBoundingClientRect();
    const box = menu.current;
    if (!at || !box) return;
    const above = window.innerHeight - at.bottom < 100;
    box.style.top = above ? "auto" : `${at.bottom + 4}px`;
    box.style.bottom = above ? `${window.innerHeight - at.top + 4}px` : "auto";
    box.style.right = `${document.documentElement.clientWidth - at.right}px`;
  }

  function start(next: "address" | "invite") {
    menu.current?.hidePopover();
    setTask(next);
    setLink(null);
    setError(null);
    dialog.current?.showModal();
    if (next === "invite") void createLink();
  }

  // Only a hash of a link is kept, so an earlier one cannot be shown again; a new one stops the old one working.
  async function createLink() {
    if (!invite) return;
    setPending(true);
    const result = await api<{ invitationToken?: string }>(`/platform/schools/${schoolId}/primary-administrator`, {
      method: "POST",
      json: { kind: "person", fullName: invite.name, email: invite.email },
      csrfToken,
    });
    setPending(false);
    if (!result.ok) return setError(result.message);
    if (result.data.invitationToken) setLink(`${window.location.origin}/invitation?token=${result.data.invitationToken}`);
  }

  async function saveAddress(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("slug") ?? "").trim();
    const result = await api(`/platform/schools/${schoolId}/slug`, { method: "PATCH", json: { slug: value }, csrfToken });
    if (!result.ok) return setError(result.fields.slug ?? result.message);
    dialog.current?.close();
    router.refresh();
  }

  return (
    <>
      <button ref={trigger} type="button" popoverTarget={id} onClick={place} aria-label={`Actions for ${school}`} className="btn btn-outline h-8 w-8 px-0">
        <MoreVertical aria-hidden className="h-4 w-4" />
      </button>
      <div ref={menu} id={id} popover="auto" className="fixed inset-auto left-auto m-0 min-w-48 rounded-md border border-border bg-white p-1 text-sm text-foreground shadow-lg">
        {canChangeAddress && (
          <button type="button" className={item} onClick={() => start("address")}>
            <Pencil aria-hidden className="h-4 w-4" />
            Change address
          </button>
        )}
        {invite && (
          <button type="button" className={item} onClick={() => start("invite")}>
            <KeyRound aria-hidden className="h-4 w-4" />
            Get invitation link
          </button>
        )}
      </div>

      <dialog ref={dialog} onClose={() => setTask(null)} aria-labelledby={`${id}-title`} className="m-auto w-full max-w-md rounded-lg border border-navy-200 bg-background p-5 text-left text-foreground backdrop:bg-black/40">
        <h2 id={`${id}-title`} className="text-base font-semibold">
          {task === "invite" ? "Invitation link" : "Change address"}
        </h2>
        <p className="mb-4 text-sm text-muted-foreground">{school}</p>

        {task === "address" && (
          <form onSubmit={saveAddress} className="flex flex-col gap-2">
            <input name="slug" defaultValue={slug} aria-label="New address" autoFocus className="w-full px-3 py-2 text-sm" />
            <span className="text-xs text-muted-foreground">Old links to this school will stop working.</span>
            {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
            <span className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => dialog.current?.close()}>
                Cancel
              </Button>
              <Button type="submit">Save</Button>
            </span>
          </form>
        )}

        {task === "invite" && invite && (
          <div className="flex flex-col gap-3 text-sm">
            <p>
              Send this to {invite.name} ({invite.email}). Any earlier link no longer works.
            </p>
            {link && <input readOnly aria-label={`Invitation link for ${invite.name}`} value={link} onFocus={(e) => e.currentTarget.select()} className="w-full px-3 py-2 font-mono text-xs" />}
            {pending && <p role="status">Making the link…</p>}
            {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
            <span className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => dialog.current?.close()}>
                Close
              </Button>
              {link && <Button type="button" onClick={() => navigator.clipboard?.writeText(link)}>Copy link</Button>}
            </span>
          </div>
        )}
      </dialog>
    </>
  );
}
