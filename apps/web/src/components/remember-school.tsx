"use client";

import { useEffect } from "react";
import { rememberSchool } from "@/lib/school-cookie";

/** Keeps the browser's note of which school's sign-in page to return to. */
export function RememberSchool({ slug }: { slug: string | undefined }) {
  useEffect(() => rememberSchool(slug), [slug]);
  return null;
}
