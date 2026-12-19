"use client";

import { createContext, useContext } from "react";
import { formatDate } from "@/lib/labels";

const Zone = createContext<string | undefined>(undefined);

/** Everything inside shows moments in this school's time zone. */
export function SchoolTime({ timeZone, children }: { timeZone: string; children: React.ReactNode }) {
  return <Zone.Provider value={timeZone}>{children}</Zone.Provider>;
}

/** A moment (when something happened), in the school's time zone, or in UTC, saying so, outside a school. */
export function Moment({ value }: { value: string | null }) {
  const timeZone = useContext(Zone);
  return <time dateTime={value ?? undefined}>{formatDate(value, timeZone)}</time>;
}
