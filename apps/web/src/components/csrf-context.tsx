"use client";

import { createContext, useContext } from "react";

const CsrfContext = createContext<string>("");

/** Gives client components the session's CSRF token for state-changing calls. */
export function CsrfProvider({ token, children }: { token: string; children: React.ReactNode }) {
  return <CsrfContext.Provider value={token}>{children}</CsrfContext.Provider>;
}

export const useCsrfToken = () => useContext(CsrfContext);
