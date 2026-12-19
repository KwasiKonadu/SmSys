import Link from "next/link";
import { serverGet } from "@/lib/server-api";

/** The header link to a person's notifications, with how many are unread. */
export async function UnreadLink() {
  const result = await serverGet<{ unread: number }>("/me/notifications/unread-count");
  const unread = result.status === "ok" ? result.data.unread : 0;
  return (
    <Link href="/notifications" className="flex items-center gap-1.5 text-sm hover:underline" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}>
      Notifications
      {unread > 0 && <span aria-hidden className="rounded-full bg-red-600 px-1.5 text-xs font-medium text-white">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
}
