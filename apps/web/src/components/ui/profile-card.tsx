import { ArrowRight } from "lucide-react";
import Link from "next/link";

/** A person in the grid view of a list. */
export function ProfileCard({ href, name, code, status, details }: { href: string; name: string; code: string; status: React.ReactNode; details: [string, string][] }) {
  const initials = name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase();
  return (
    <li className="flex">
      <Link href={href} className="panel group flex w-full flex-col gap-3 rounded-xl p-3.5 transition-all hover:-translate-y-0.5 hover:shadow-md">
        <span className="flex items-center gap-2.5">
          <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-navy-100 text-xs font-semibold text-navy-800">{initials}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{name}</span>
            <span className="block truncate font-mono text-[11px] text-muted-foreground">{code}</span>
          </span>
          <span className="self-start">{status}</span>
        </span>
        <span className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
          {details.map(([label, value]) => (
            <span key={label} className="min-w-0">
              <span className="block text-[11px] text-muted-foreground">{label}</span>
              <span className="block truncate">{value}</span>
            </span>
          ))}
        </span>
        <span aria-hidden className="ml-auto mt-auto flex h-6 w-6 items-center justify-center rounded-full text-slate-400 group-hover:bg-navy-800 group-hover:text-white">
          <ArrowRight className="h-3.5 w-3.5" />
        </span>
      </Link>
    </li>
  );
}
