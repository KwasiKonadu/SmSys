"use client";

// Full-screen splash shown on first load and on every navigation inside the app.
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo } from "@/components/ui/logo";

const MIN_MS = 450; // never flash by
const FADE_MS = 200;

// Progress traces, drawn left to right. Each loop of the animation swaps to a different one.
const TRACES = {
  // rising grades, step by step
  steps: "M0 70 H40 V56 H80 V42 H120 V28 H160 V14 H200 L220 4 L240 14",
  // a steady climb with a dip on the way
  growth: "M0 66 L50 52 L90 58 L140 30 L180 38 L240 8",
  // a tick for a job well done
  tick: "M0 40 H70 L100 66 L150 14 H240",
} as const;
const KEYS = Object.keys(TRACES) as (keyof typeof TRACES)[];

export function SplashScreen() {
  const pathname = usePathname();
  const [state, setState] = useState<"on" | "leaving" | "off">("on");
  const [solid, setSolid] = useState(true); // the first load is solid, later navigations are frosted
  const [prevPath, setPrevPath] = useState(pathname);
  const [navId, setNavId] = useState(0);
  const [trace, setTrace] = useState<keyof typeof TRACES>("steps");

  if (pathname !== prevPath) {
    setPrevPath(pathname);
    if (state === "off") setSolid(false);
    setState("on");
    setNavId((n) => n + 1);
  }

  useEffect(() => {
    if (state !== "on") return;
    const t = setTimeout(() => setState("leaving"), MIN_MS);
    return () => clearTimeout(t);
  }, [state, navId]);
  useEffect(() => {
    if (state !== "leaving") return;
    const t = setTimeout(() => setState("off"), FADE_MS);
    return () => clearTimeout(t);
  }, [state]);

  if (state === "off") return null;
  const next = () =>
    setTrace((cur) => {
      const others = KEYS.filter((k) => k !== cur);
      return others[Math.floor(Math.random() * others.length)];
    });

  return (
    <div
      role="status"
      aria-label="Loading"
      className={[
        "fixed inset-0 z-100 flex flex-col items-center justify-center overflow-hidden transition-opacity print:hidden",
        solid ? "bg-[linear-gradient(170deg,var(--navy-900)_0%,var(--navy-700)_45%,var(--navy-800)_100%)]" : "bg-white/50 backdrop-blur-md",
        state === "leaving" ? "pointer-events-none opacity-0" : "opacity-100",
      ].join(" ")}
      style={{ transitionDuration: `${FADE_MS}ms` }}
    >
      <div className="splash-in relative flex flex-col items-center gap-5">
        <div
          className={`flex h-16 w-16 items-center justify-center rounded-2xl shadow-lg ring-1 ${
            solid ? "bg-white ring-white/20" : "bg-white ring-navy-900/10"
          }`}
        >
          <Logo className="h-11 w-11" />
        </div>
        <p className={`text-lg font-bold ${solid ? "text-white" : "text-navy-900"}`}>School Management</p>
        <svg viewBox="0 0 240 80" className="h-16 w-60" aria-hidden="true">
          <path d="M0 74 H240" stroke={solid ? "white" : "var(--navy-900)"} strokeOpacity={solid ? 0.12 : 0.15} strokeWidth="1" fill="none" />
          <path
            key={trace}
            d={TRACES[trace]}
            pathLength={1}
            className="splash-trace"
            onAnimationIteration={next}
            fill="none"
            stroke={solid ? "#ffffff" : "var(--navy-800)"}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </div>
  );
}
