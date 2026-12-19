import Link from "next/link";

/** One figure with what it counts, and optionally the report behind it. */
export function Stat({ label, value, href }: { label: string; value: string | number; href?: string }) {
  return (
    <div className="rounded-md border border-foreground/15 px-3 py-2">
      <dt className="text-sm text-foreground/70">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{href ? <Link className="underline decoration-foreground/30 underline-offset-4" href={href}>{value}</Link> : value}</dd>
    </div>
  );
}

export const Stats = ({ children }: { children: React.ReactNode }) => <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{children}</dl>;

/** Labelled horizontal bars for comparing amounts; every value is also written out. */
export function BarList({ label, items }: { label: string; items: { key: string; label: string; value: number }[] }) {
  const most = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className="flex flex-col gap-1.5 text-sm">
      {items.map((i) => (
        <li key={i.key} className="grid grid-cols-[minmax(6rem,12rem)_1fr_3rem] items-center gap-2">
          <span className="truncate">{i.label}</span>
          <span aria-hidden className="h-3 rounded-sm bg-foreground/10"><span className="block h-full rounded-sm bg-foreground/60" style={{ width: `${(i.value / most) * 100}%` }} /></span>
          <span className="text-right tabular-nums">{i.value}</span>
        </li>
      ))}
    </ul>
  );
}
