import { dateOnly } from "@/lib/labels";

/*
 * The academic year as a bar: each period as a block, each gap between them as a break, and the period being
 * typed on a line of its own underneath, so an overlap is seen before it is saved.
 */

interface Span {
  startDate: string;
  endDate: string;
}
export interface Gap extends Span {
  days: number;
}

const DAY = 86_400_000;
const dayOf = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY);
const dateOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const short = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const count = (days: number) => `${days} day${days === 1 ? "" : "s"}`;
const COLOURS = ["#2b3a8c", "#4776e6", "#8e54e9"];

/** The days of the year that no period covers. */
export function gapsIn(year: Span, periods: Span[]): Gap[] {
  const gaps: Gap[] = [];
  let next = dayOf(year.startDate);
  const add = (until: number) => until >= next && gaps.push({ startDate: dateOf(next), endDate: dateOf(until), days: until - next + 1 });
  for (const p of [...periods].sort((a, b) => a.startDate.localeCompare(b.startDate))) {
    add(dayOf(p.startDate) - 1);
    next = Math.max(next, dayOf(p.endDate) + 1);
  }
  add(dayOf(year.endDate));
  return gaps;
}

export function PeriodTimeline({ year, periods, draft, onPick }: {
  year: Span;
  periods: (Span & { id: string; name: string })[];
  /** what is in the form for a new period, possibly unfinished */
  draft: Span & { name: string };
  /** given when periods can be added: a break was chosen */
  onPick?: (gap: Gap) => void;
}) {
  const first = dayOf(year.startDate);
  const total = dayOf(year.endDate) - first + 1;
  const place = (from: number, to: number) => {
    const left = Math.max(0, ((from - first) / total) * 100);
    return { left: `${left}%`, width: `${Math.max(0, Math.min(100, ((to - first + 1) / total) * 100) - left)}%` };
  };
  const spot = (s: Span) => place(dayOf(s.startDate), dayOf(s.endDate));

  // The first of each month after the year starts.
  const months: { day: number; label: string }[] = [];
  const start = new Date(first * DAY);
  for (let i = 1; ; i++) {
    const at = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1);
    if (at / DAY > first + total - 1) break;
    months.push({ day: at / DAY, label: new Date(at).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) });
  }

  const gaps = gapsIn(year, periods);
  const typed = draft.startDate && draft.endDate ? draft : null;
  const backwards = typed && typed.endDate < typed.startDate;
  const outside = typed && (typed.startDate < year.startDate || typed.endDate > year.endDate);
  const clash = typed && periods.find((p) => p.startDate <= typed.endDate && p.endDate >= typed.startDate);
  const problem = backwards ? "The end date is before the start date." : clash ? `These dates run into ${clash.name}, ${dateOnly(clash.startDate)} to ${dateOnly(clash.endDate)}.` : outside ? "These dates go beyond the academic year." : null;

  return (
    <div className="flex flex-col gap-2">
      <div aria-hidden className="relative h-12 overflow-hidden rounded-lg border border-navy-200 bg-navy-50">
        {gaps.map((g) => (
          <button
            key={g.startDate}
            type="button"
            tabIndex={-1}
            disabled={!onPick}
            onClick={() => onPick?.(g)}
            title={`Break: ${dateOnly(g.startDate)} to ${dateOnly(g.endDate)}`}
            className="absolute inset-y-0 truncate text-[11px] font-medium text-muted-foreground enabled:cursor-pointer enabled:hover:bg-amber-100"
            style={{ ...spot(g), backgroundImage: "repeating-linear-gradient(45deg, transparent 0 5px, rgb(100 116 139 / 0.14) 5px 10px)" }}
          >
            {g.days / total > 0.06 ? "Break" : ""}
          </button>
        ))}
        {periods.map((p, i) => (
          <span key={p.id} title={`${p.name}: ${dateOnly(p.startDate)} to ${dateOnly(p.endDate)}`} className="absolute inset-y-0 flex items-center justify-center overflow-hidden border-x border-white px-1 text-xs font-semibold whitespace-nowrap text-white" style={{ ...spot(p), background: COLOURS[i % COLOURS.length] }}>
            <span className="truncate">{p.name}</span>
          </span>
        ))}
      </div>
      {typed && !backwards && (
        <div aria-hidden className="relative h-7">
          <span className={`absolute inset-y-0 flex min-w-1 items-center justify-center overflow-hidden rounded border-2 border-dashed px-1 text-xs font-medium whitespace-nowrap ${problem ? "border-rose-500 bg-rose-50 text-rose-700" : "border-emerald-500 bg-emerald-50 text-emerald-800"}`} style={spot(typed)}>
            <span className="truncate">{typed.name || "New period"}</span>
          </span>
        </div>
      )}
      <div aria-hidden className="relative h-4 text-[11px] text-muted-foreground">
        <span className="absolute left-0">{short(year.startDate)}</span>
        {months.filter((m) => (m.day - first) / total > 0.08 && (m.day - first) / total < 0.9).map((m) => (
          <span key={m.day} className="absolute hidden -translate-x-1/2 sm:block" style={{ left: `${((m.day - first) / total) * 100}%` }}>{m.label}</span>
        ))}
        <span className="absolute right-0">{short(year.endDate)}</span>
      </div>
      {problem && <p aria-live="polite" className="text-sm text-destructive">{problem}</p>}
      {periods.length > 0 && gaps.length > 0 && (
        <ul aria-label="Breaks" className="flex flex-wrap gap-2 text-xs">
          {gaps.map((g) => {
            const text = `Break · ${count(g.days)} · ${short(g.startDate)}${g.days > 1 ? ` to ${short(g.endDate)}` : ""}`;
            return (
              <li key={g.startDate}>
                {onPick ? (
                  <button type="button" onClick={() => onPick(g)} title="Fill the new period with these dates" className="rounded-full border border-dashed border-navy-200 px-3 py-1 text-muted-foreground hover:border-amber-400 hover:bg-amber-50">{text}</button>
                ) : (
                  <span className="rounded-full border border-dashed border-navy-200 px-3 py-1 text-muted-foreground">{text}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
