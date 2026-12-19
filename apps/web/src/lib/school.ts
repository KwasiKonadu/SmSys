import "server-only";
import { cache } from "react";
import { getAccess, serverGet } from "./server-api";
import type { SchoolOverview } from "./types";

/** The school's overview, fetched once per render however many components ask. */
export const getOverview = cache((schoolId: string) => serverGet<SchoolOverview>(`/schools/${schoolId}/overview`));

/** What the signed-in user may do in this school. The API still checks every request. */
export async function schoolPermissions(schoolId: string) {
  const access = await getAccess();
  const entry = access?.schools.find((s) => s.school.id === schoolId || s.school.slug === schoolId);
  return new Set(entry?.permissions ?? []);
}
