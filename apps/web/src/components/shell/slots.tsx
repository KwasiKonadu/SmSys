"use client";

// Places in the sidebar and top bar that a nested layout (a school's area) fills through portals.
import { createContext, useContext, useMemo, useState } from "react";
import { createPortal } from "react-dom";

type Name = "title" | "nav" | "tabs" | "account";
type Slots = Record<Name, HTMLElement | null> & { set: Record<Name, (el: HTMLElement | null) => void> };

const SlotsContext = createContext<Slots | null>(null);

export function ShellSlotsProvider({ children }: { children: React.ReactNode }) {
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [nav, setNav] = useState<HTMLElement | null>(null);
  const [tabs, setTabs] = useState<HTMLElement | null>(null);
  const [account, setAccount] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ title, nav, tabs, account, set: { title: setTitle, nav: setNav, tabs: setTabs, account: setAccount } }), [title, nav, tabs, account]);
  return <SlotsContext.Provider value={value}>{children}</SlotsContext.Provider>;
}

export const useShellSlots = () => useContext(SlotsContext);

export function ShellPortal({ to, children }: { to: Name; children: React.ReactNode }) {
  const element = useShellSlots()?.[to];
  return element ? createPortal(children, element) : null;
}
