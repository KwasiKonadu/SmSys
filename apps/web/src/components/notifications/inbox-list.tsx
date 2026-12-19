"use client";

import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { formatDate } from "@/lib/labels";
import type { InboxItem } from "./types";

export function InboxList({ items, unread }: { items: InboxItem[]; unread: number }) {
  const { run, busy, error } = useMutation();
  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm">{unread} unread</p>
        <Button variant="secondary" disabled={busy !== null || unread === 0} onClick={() => run("all", "/me/notifications/read-all", { json: {} })}>Mark all as read</Button>
      </div>
      {items.length === 0 ? <p className="text-sm text-foreground/70">No notifications to show.</p> : (
        <ul aria-label="Notifications" className="divide-y divide-foreground/10 rounded-lg border border-foreground/15">
          {items.map((n) => (
            <li key={n.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className={n.readAt ? "" : "font-semibold"}>{n.title}{!n.readAt && <span className="sr-only"> (unread)</span>}</p>
                <p className="whitespace-pre-line">{n.body}</p>
                <p className="text-foreground/60">{n.school.name} · {formatDate(n.createdAt)}</p>
              </div>
              {!n.readAt && <Button variant="secondary" disabled={busy !== null} onClick={() => run(n.id, `/me/notifications/${n.id}/read`, { json: {} })}>Mark as read</Button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
