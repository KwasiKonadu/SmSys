"use client";

import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { type InputHTMLAttributes, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

/*
 * Date and time fields with their own pick-list, drawn like the rest of the app instead of by the browser.
 * The field stays an ordinary text input holding `2026-01-31` or `08:30`, so it can be typed into, submitted in a
 * form and read by `onChange` exactly as the browser's own date and time inputs were.
 */

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "size"> & { id: string };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${pad(m + 1)}-${pad(d)}`;

/** Parses `YYYY-MM-DD`; a date that does not exist (such as 2026-02-30) is not one. */
function parseDate(text: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const check = new Date(Date.UTC(y, m, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m && check.getUTCDate() === d ? { y, m, d } : null;
}

function today() {
  const now = new Date();
  return { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() };
}

/** Sets the field's value the way typing would, so React's `onChange` runs for controlled and uncontrolled fields. */
function commit(input: HTMLInputElement | null, value: string) {
  if (!input) return;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Opens and closes a pick-list that floats over everything, including a side panel or pop-up it sits in. */
function useFloating(height: number) {
  const anchor = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  useLayoutEffect(() => {
    const element = list.current;
    if (!open || !element) return;
    const box = anchor.current!.getBoundingClientRect();
    const below = window.innerHeight - box.bottom >= height + 8 || box.top < height + 8;
    setPlace({
      top: below ? box.bottom + 4 : box.top - height - 4,
      left: Math.max(8, Math.min(box.left, window.innerWidth - element.offsetWidth - 8)),
    });
    if (!element.matches(":popover-open")) element.showPopover();
  }, [open, height]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const away = (event: PointerEvent) => {
      if (!anchor.current?.contains(event.target as Node) && !list.current?.contains(event.target as Node)) close();
    };
    const scrolled = (event: Event) => {
      if (!list.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", away);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  return { anchor, list, open, setOpen, place };
}

const popup =
  "m-0 overflow-visible rounded-lg border border-navy-200 bg-white p-0 text-foreground shadow-xl shadow-navy-900/10";

function Shell({
  props,
  kind,
  height,
  placeholder,
  Panel,
}: {
  props: Props;
  kind: "date" | "time";
  height: number;
  placeholder: string;
  Panel: React.ComponentType<{ value: string; pick: (value: string, close?: boolean) => void; close: () => void }>;
}) {
  const { className, onKeyDown, disabled, ...rest } = props;
  const input = useRef<HTMLInputElement>(null);
  const { anchor, list, open, setOpen, place } = useFloating(height);
  // The field's text when the list was opened or last picked from; the list starts from it.
  const [snapshot, setSnapshot] = useState("");

  function toggle(next: boolean) {
    if (next) setSnapshot(input.current?.value ?? "");
    setOpen(next);
  }
  const Icon = kind === "date" ? CalendarDays : Clock;

  function pick(value: string, close = true) {
    commit(input.current, value);
    setSnapshot(value);
    if (close) {
      setOpen(false);
      input.current?.focus();
    }
  }

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event);
    if (event.key === "ArrowDown" && !open) {
      event.preventDefault();
      toggle(true);
    } else if (event.key === "Escape" && open) {
      // Closes the list only, not the panel or pop-up the field is in.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <div ref={anchor} className="relative flex">
      <input
        ref={input}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder}
        data-picker={kind}
        pattern={kind === "date" ? "\\d{4}-\\d{2}-\\d{2}" : "\\d{2}:\\d{2}"}
        title={kind === "date" ? "Use the form YYYY-MM-DD" : "Use the form HH:MM"}
        disabled={disabled}
        {...rest}
        onKeyDown={keys}
        className={`h-9 w-full min-w-0 px-3 pr-9 text-sm ${className ?? ""}`}
      />
      <button
        type="button"
        disabled={disabled}
        // Not named after the field, so the field's own label stays the only match for it.
        aria-label={kind === "date" ? "Open calendar" : "Open clock"}
        aria-expanded={open}
        onClick={() => toggle(!open)}
        className="absolute inset-y-0 right-0 flex w-9 cursor-pointer items-center justify-center rounded-r-md text-muted-foreground hover:text-primary disabled:cursor-not-allowed"
      >
        <Icon className="h-4 w-4" aria-hidden />
      </button>
      {open && (
        <div
          ref={list}
          popover="manual"
          role="dialog"
          aria-label={kind === "date" ? "Calendar" : "Clock"}
          style={{ position: "fixed", inset: "auto", top: place.top, left: place.left }}
          className={popup}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              input.current?.focus();
            }
          }}
        >
          <Panel key={snapshot} value={snapshot} pick={pick} close={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

const cell = "flex h-8 w-8 items-center justify-center rounded-md text-sm";

function Calendar({ value, min, max, required, pick }: { value: string; min?: string; max?: string; required?: boolean; pick: (value: string) => void }) {
  const selected = parseDate(value);
  const now = today();
  const start = selected ?? now;
  const [view, setView] = useState({ y: start.y, m: start.m });
  const grid = useRef<HTMLDivElement>(null);

  const first = (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const out = (text: string) => (min !== undefined && text < min) || (max !== undefined && text > max);
  const [months, setMonths] = useState(false);
  // Days move by month; the month list moves by year.
  const shift = (by: number) => setView(({ y, m }) => (months ? { y: y + by, m } : { y: y + Math.floor((m + by) / 12), m: (m + by + 12) % 12 }));

  /** Arrow keys move between days. */
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    const current = (event.target as HTMLElement).closest<HTMLElement>("[data-day]");
    if (!by || !current) return;
    event.preventDefault();
    const at = Number(current.dataset.day) + by;
    if (at < 1 || at > days) return;
    grid.current?.querySelector<HTMLElement>(`[data-day="${at}"]:not(:disabled)`)?.focus();
  }

  // One day takes part in tabbing; the arrow keys move between the rest.
  const inView = (d: { y: number; m: number; d: number } | null) => (d && d.y === view.y && d.m === view.m ? d.d : null);
  const focusDay = inView(selected) ?? inView(now) ?? 1;

  const arrow = "flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-navy-100 hover:text-navy-800";

  return (
    <div className="w-[20rem] p-3">
      <div className="mb-2 flex items-center gap-1">
        <button type="button" aria-label={months ? "Previous year" : "Previous month"} onClick={() => shift(-1)} className={arrow}>
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Choose month and year"
          aria-expanded={months}
          onClick={() => setMonths((v) => !v)}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md text-sm font-semibold text-navy-800 hover:bg-navy-100"
        >
          {months ? view.y : `${MONTHS[view.m]} ${view.y}`}
          <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${months ? "rotate-180" : ""}`} aria-hidden />
        </button>
        <button type="button" aria-label={months ? "Next year" : "Next month"} onClick={() => shift(1)} className={arrow}>
          <ChevronRight className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {months ? (
        <div className="grid grid-cols-3 gap-1">
          {MONTHS.map((name, i) => (
            <button
              key={name}
              type="button"
              aria-pressed={view.m === i}
              onClick={() => {
                setView({ ...view, m: i });
                setMonths(false);
              }}
              className={`h-10 cursor-pointer rounded-md text-sm ${view.m === i ? "bg-primary font-semibold text-white" : "hover:bg-navy-100"}`}
            >
              {name.slice(0, 3)}
            </button>
          ))}
        </div>
      ) : (
        <>
      <div ref={grid} onKeyDown={move} className="grid grid-cols-7 gap-y-0.5 justify-items-center">
        {WEEKDAYS.map((name) => (
          <span key={name} className="flex h-7 w-8 items-center justify-center text-[11px] font-medium text-muted-foreground">{name}</span>
        ))}
        {Array.from({ length: first }, (_, i) => (
          <span key={`gap-${i}`} aria-hidden />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const day = i + 1;
          const text = iso(view.y, view.m, day);
          const chosen = selected && selected.y === view.y && selected.m === view.m && selected.d === day;
          const current = now.y === view.y && now.m === view.m && now.d === day;
          return (
            <button
              key={day}
              type="button"
              data-day={day}
              disabled={out(text)}
              aria-label={`${day} ${MONTHS[view.m]} ${view.y}`}
              aria-pressed={chosen ? true : undefined}
              aria-current={current ? "date" : undefined}
              tabIndex={day === focusDay ? 0 : -1}
              onClick={() => pick(text)}
              className={`${cell} cursor-pointer disabled:cursor-not-allowed disabled:opacity-30 ${
                chosen ? "bg-primary font-semibold text-white" : current ? "border border-primary text-primary hover:bg-navy-100" : "hover:bg-navy-100"
              }`}
            >
              {day}
            </button>
          );
        })}
      </div>
        </>
      )}
      <div className="mt-2 flex items-center justify-between border-t border-navy-200 pt-2">
        <button
          type="button"
          disabled={out(iso(now.y, now.m, now.d))}
          onClick={() => pick(iso(now.y, now.m, now.d))}
          className="cursor-pointer rounded-md px-2 py-1 text-sm font-medium text-primary hover:bg-navy-100 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Today
        </button>
        {!required && (
          <button type="button" onClick={() => pick("")} className="cursor-pointer rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-navy-100 hover:text-navy-800">
            Clear
          </button>
        )}
      </div>
    </div>
  );
}

/** A date field: type `2026-01-31`, or open the calendar. */
export function DateInput(props: Props) {
  const { min, max, required } = props;
  return (
    <Shell
      props={props}
      kind="date"
      height={340}
      placeholder="YYYY-MM-DD"
      Panel={({ value, pick }) => <Calendar value={value} min={min as string | undefined} max={max as string | undefined} required={required} pick={pick} />}
    />
  );
}

const HOURS = Array.from({ length: 24 }, (_, i) => pad(i));
const MINUTES = Array.from({ length: 12 }, (_, i) => pad(i * 5));

function parseTime(text: string) {
  const match = /^(\d{2}):(\d{2})/.exec(text.trim());
  return match && Number(match[1]) < 24 && Number(match[2]) < 60 ? { h: match[1], m: match[2] } : null;
}

function ClockList({ value, pick, close }: { value: string; pick: (value: string, close?: boolean) => void; close: () => void }) {
  const time = parseTime(value);
  const [hour, setHour] = useState(time?.h ?? "08");
  const minutes = time && !MINUTES.includes(time.m) ? [...MINUTES, time.m].sort() : MINUTES;
  const column = useRef<HTMLDivElement>(null);

  useEffect(() => {
    column.current?.querySelectorAll<HTMLElement>("[aria-pressed=true]").forEach((el) => el.scrollIntoView({ block: "center" }));
  }, []);

  const item = (on: boolean) =>
    `flex h-8 w-full cursor-pointer items-center justify-center rounded-md text-sm tabular-nums ${on ? "bg-primary font-semibold text-white" : "hover:bg-navy-100"}`;

  return (
    <div className="w-44 p-2">
      <div ref={column} className="grid grid-cols-2 gap-2">
        <div role="group" aria-label="Hour" className="flex max-h-56 flex-col gap-0.5 overflow-y-auto pr-1">
          {HOURS.map((h) => (
            <button key={h} type="button" aria-pressed={hour === h} onClick={() => setHour(h)} className={item(hour === h)}>
              {h}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Minute" className="flex max-h-56 flex-col gap-0.5 overflow-y-auto pr-1">
          {minutes.map((m) => (
            <button key={m} type="button" aria-pressed={time?.m === m} onClick={() => pick(`${hour}:${m}`)} className={item(time?.m === m)}>
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between border-t border-navy-200 pt-2">
        <button
          type="button"
          onClick={() => {
            const now = new Date();
            pick(`${pad(now.getHours())}:${pad(now.getMinutes())}`);
          }}
          className="cursor-pointer rounded-md px-2 py-1 text-sm font-medium text-primary hover:bg-navy-100"
        >
          Now
        </button>
        <button type="button" onClick={close} className="cursor-pointer rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-navy-100 hover:text-navy-800">
          Done
        </button>
      </div>
    </div>
  );
}

/** A time field: type `08:30`, or choose the hour and minute. */
export function TimeInput(props: Props) {
  return <Shell props={props} kind="time" height={300} placeholder="HH:MM" Panel={ClockList} />;
}
