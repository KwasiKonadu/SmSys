import type { LucideIcon } from "lucide-react";
import Link from "next/link";

const TONES = {
  navy: "text-navy-900 [--gb-fill:#f2f5fe]",
  amber: "text-amber-900 [--gb-fill:#fffbeb]",
  rose: "text-rose-900 [--gb-fill:#fff1f2]",
  sky: "text-sky-900 [--gb-fill:#f0f9ff]",
  emerald: "text-emerald-900 [--gb-fill:#ecfdf5]",
};

/** One figure with what it counts, and optionally the report behind it. `icon` and `hint` are for headline figures. */
export function Stat({ label, value, href, wholeCard, icon: Icon, hint, tone = "navy" }: { label: string; value: string | number; href?: string; /** the whole card is the link, named by its figure and label */ wholeCard?: boolean; icon?: LucideIcon; hint?: string; tone?: keyof typeof TONES }) {
  return (
    <div className={`gradient-border group relative overflow-hidden rounded-lg px-4 py-3 ${href ? "cursor-pointer" : ""} ${TONES[tone]}`}>
      <span aria-hidden className="absolute -bottom-10 -right-10 h-28 w-28 rounded-full bg-current opacity-[0.06] transition-transform duration-300 group-hover:scale-150" />
      {Icon && <Icon aria-hidden className="pointer-events-none absolute -bottom-1 -right-1 h-14 w-14 -rotate-8 stroke-[1.5] opacity-25" />}
      <dt className="relative text-xs opacity-65">{label}</dt>
      <dd className={`${href ? "" : "relative "}text-xl font-medium leading-tight tabular-nums`}>
        {href ? (
          <Link
            className="after:absolute after:inset-0"
            aria-label={wholeCard ? `${value} ${label}` : undefined}
            href={href}
          >
            {value}
          </Link>
        ) : (
          value
        )}
      </dd>
      {hint && <dd className={`${href ? "" : "relative "}mt-0.5 truncate text-[11px] opacity-60`}>{hint}</dd>}
    </div>
  );
}

export const Stats = ({ children }: { children: React.ReactNode }) => <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{children}</dl>;

/** Labelled horizontal bars for comparing amounts; every value is also written out. */
export function BarList({ label, items }: { label: string; items: { key: string; label: string; value: number; href?: string }[] }) {
  const most = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className="flex flex-col gap-2 text-sm">
      {items.map((i) => (
        <li key={i.key} className="grid grid-cols-[minmax(6rem,12rem)_1fr_3rem] items-center gap-2">
          {i.href ? <Link className="truncate link" href={i.href}>{i.label}</Link> : <span className="truncate">{i.label}</span>}
          <span aria-hidden className="h-2.5 rounded-full bg-navy-50">
            <span className="block h-full rounded-full bg-linear-to-r from-[#4776e6] to-[#8e54e9]" style={{ width: `${(i.value / most) * 100}%` }} />
          </span>
          <span className="text-right font-medium tabular-nums">{i.value}</span>
        </li>
      ))}
    </ul>
  );
}

