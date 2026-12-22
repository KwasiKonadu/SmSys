"use client";

import dynamic from "next/dynamic";

const loading = () => <div className="h-56 animate-pulse rounded-lg bg-navy-50" />;

export const LineGraph = dynamic(() => import("./charts").then((m) => m.LineGraph), { ssr: false, loading });
export const BarGraph = dynamic(() => import("./charts").then((m) => m.BarGraph), { ssr: false, loading });
export const PieGraph = dynamic(() => import("./charts").then((m) => m.PieGraph), { ssr: false, loading });
