"use client";

// The dashboard's charts: line, bar and pie. Loaded through charts-lazy, so the chart library arrives after the
// figures. A chart with nothing to plot keeps its frame and says why, so the page has one shape from the first day.
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/** Checked for colour-blind separation in this order. Every slice is also named and written out. */
const COLOURS = ["#4776e6", "#e08a1e", "#0f9d8a", "#8b5cf6", "#d9466f"];
const EMPTY = "#e8edf9";
const GRID = "#e8ecf1";
const axis = { tick: { fontSize: 11, fill: "#64748b" }, axisLine: false, tickLine: false } as const;

export interface Point {
  /** Along the bottom, or the name of a slice. */
  label: string;
  value: number;
  /** The value written out, with anything that explains it. */
  text: string;
}

/** How amounts are written on the upright axis. A name, not a function: it comes from a server page. */
export type Unit = "percent" | "money" | "count";
const short = (unit: Unit) => (v: number) => (unit === "percent" ? `${v}%` : v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v));

function Hover({ active, payload }: { active?: boolean; payload?: readonly { payload?: unknown }[] }) {
  const point = payload?.[0]?.payload as Point | undefined;
  return active && point ? (
    <div className="rounded-lg border border-navy-200 bg-white px-3 py-2 text-xs shadow-lg">
      <p className="font-semibold">{point.label}</p>
      <p className="text-muted-foreground">{point.text}</p>
    </div>
  ) : null;
}

const Note = ({ children }: { children: string }) => (
  <p className="absolute inset-0 flex items-center justify-center text-center">
    <span className="rounded-md bg-white/90 px-2 py-1 text-xs text-muted-foreground">{children}</span>
  </p>
);

/** The same figures for screen readers, which get nothing from the drawing. */
const Table = ({ label, data }: { label: string; data: Point[] }) => (
  <table className="sr-only">
    <caption>{label}</caption>
    <tbody>{data.map((p) => <tr key={p.label}><th scope="row">{p.label}</th><td>{p.text}</td></tr>)}</tbody>
  </table>
);

interface SeriesProps {
  label: string;
  data: Point[];
  unit: Unit;
  /** Said over an empty frame. */
  empty: string;
  /** What runs along the bottom while there is nothing to plot. */
  placeholders: string[];
}
const framed = ({ data, placeholders }: SeriesProps): Point[] => (data.length ? data : placeholders.map((label) => ({ label, value: 0, text: "" })));
const domain = (unit: Unit, some: boolean): [number, number | "auto"] => (unit === "percent" ? [0, 100] : [0, some ? "auto" : 100]);

/** One amount over time, as a line over a soft fill. */
export function LineGraph(props: SeriesProps) {
  const { label, data, unit, empty } = props;
  const id = label.replace(/\W/g, "");
  return (
    <figure className="relative min-h-56 flex-1">
      {/* Fills the card, which is as tall as the pie beside it. */}
      <div aria-hidden className="absolute inset-0">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={framed(props)} margin={{ top: 8, right: 12, left: -12, bottom: 0 }} accessibilityLayer={false}>
            <defs>
              <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={COLOURS[0]} stopOpacity={0.3} />
                <stop offset="100%" stopColor={COLOURS[0]} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" minTickGap={24} {...axis} />
            <YAxis width={52} domain={domain(unit, data.length > 0)} tickFormatter={short(unit)} {...axis} />
            {data.length > 0 && <Tooltip cursor={{ stroke: GRID }} content={Hover} />}
            {data.length > 0 && <Area type="monotone" dataKey="value" stroke={COLOURS[0]} strokeWidth={2} fill={`url(#${id})`} dot={{ r: 3, fill: COLOURS[0] }} activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }} isAnimationActive={false} />}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {data.length === 0 && <Note>{empty}</Note>}
      <Table label={label} data={data} />
    </figure>
  );
}

/** Amounts side by side, as upright bars. */
export function BarGraph(props: SeriesProps) {
  const { label, data, unit, empty } = props;
  return (
    <figure className="relative min-h-56 flex-1">
      {/* Fills the card, which is as tall as the pie beside it. */}
      <div aria-hidden className="absolute inset-0">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={framed(props)} margin={{ top: 18, right: 12, left: -12, bottom: 0 }} accessibilityLayer={false}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" interval="preserveStartEnd" minTickGap={8} {...axis} />
            <YAxis width={52} allowDecimals={false} domain={domain(unit, data.length > 0)} tickFormatter={short(unit)} {...axis} />
            {data.length > 0 && <Tooltip cursor={{ fill: "#f2f5fe" }} content={Hover} />}
            <Bar dataKey="value" fill={COLOURS[0]} radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false}>
              {data.length > 0 && data.length <= 8 && <LabelList dataKey="value" position="top" formatter={(v) => short(unit)(Number(v))} fontSize={11} fill="#334155" />}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {data.length === 0 && <Note>{empty}</Note>}
      <Table label={label} data={data} />
    </figure>
  );
}

/** Parts of one whole, as a ring or a full pie, with each part named and written out under it. */
export function PieGraph({ label, data, empty, centre, caption, ring = true }: { label: string; data: Point[]; empty: string; /** in the hole of the ring */ centre?: string; caption?: string; ring?: boolean }) {
  const whole = data.reduce((sum, p) => sum + p.value, 0);
  return (
    <figure>
      <div aria-hidden className="relative h-48">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart accessibilityLayer={false}>
            <Pie data={whole ? data : [{ label: "", value: 1, text: "" }]} dataKey="value" nameKey="label" innerRadius={ring ? "62%" : 0} outerRadius="95%" startAngle={90} endAngle={-270} stroke="#fff" strokeWidth={2} isAnimationActive={false}>
              {whole ? data.map((p, i) => <Cell key={p.label} fill={COLOURS[i % COLOURS.length]} />) : <Cell fill={EMPTY} />}
            </Pie>
            {whole > 0 && <Tooltip content={Hover} />}
          </PieChart>
        </ResponsiveContainer>
        {ring && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-xl font-bold tabular-nums text-navy-900">{whole ? centre : "—"}</span>
            {whole > 0 && <span className="text-xs text-muted-foreground">{caption}</span>}
          </div>
        )}
      </div>
      {!whole && <p className="mt-2 text-center text-xs text-muted-foreground">{empty}</p>}
      <ul aria-label={label} className="mt-3 text-sm">
        {data.map((p, i) => (
          <li key={p.label} className="flex items-center gap-2 py-0.5">
            <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: COLOURS[i % COLOURS.length] }} />
            <span className="truncate text-muted-foreground">{p.label}</span>
            <span className="ml-auto shrink-0 font-semibold tabular-nums">{p.text}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

