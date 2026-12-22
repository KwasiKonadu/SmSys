import { Bell } from "lucide-react";
import Link from "next/link";
import { serverGet } from "@/lib/server-api";

/** The header link to a person's notifications, with how many are unread. */
export async function UnreadLink() {
  const result = await serverGet<{ unread: number }>("/me/notifications/unread-count");
  const unread = result.status === "ok" ? result.data.unread : 0;
  return (
    <Link href="/notifications" title="Notifications" className="relative flex h-9 w-9 items-center justify-center rounded-lg hover:bg-navy-100" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}>
      <Bell aria-hidden className="h-5 w-5" />
      {unread > 0 && <span aria-hidden className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-navy-800 px-1 text-[10px] font-bold text-white">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
}
