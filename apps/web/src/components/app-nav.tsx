import Link from "next/link";
import { getAccess } from "@/lib/server-api";

/** Links to the areas this person can use. The API still decides what they may do there. */
export async function AppNav() {
  const access = await getAccess();
  const platform = access?.platform.permissions.some((p) =>
    ["platform.dashboard.read", "platform.registrations.read"].includes(p),
  );
  return (
    <nav aria-label="Main" className="flex items-center gap-4 text-sm">
      <Link href="/" className="hover:underline">
        Home
      </Link>
      {platform && (
        <Link href="/platform" className="hover:underline">
          Platform administration
        </Link>
      )}
    </nav>
  );
}
