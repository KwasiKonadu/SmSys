import Link from "next/link";
import { SignOutButton } from "@/components/sign-out-button";

/** For someone signed in to an account that does not belong to the school whose address they opened. */
export function NoSchoolAccess({ name, email, csrfToken }: { name: string; email: string; csrfToken: string }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <h1 className="page-title">{name}</h1>
      <p className="text-sm">
        You are signed in as {email}, which belongs elsewhere. This school’s staff have their own accounts here.
      </p>
      <p className="text-sm text-muted-foreground">Sign out first, or open this address in a private window.</p>
      <div className="flex items-center gap-4">
        <SignOutButton csrfToken={csrfToken} stay />
        <Link href="/start" className="text-sm link">
          Back to my pages
        </Link>
      </div>
    </div>
  );
}
