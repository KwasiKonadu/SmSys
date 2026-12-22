import { serverGet } from "@/lib/server-api";
import type { StaffPage } from "@/lib/types";

/** What a form needs to assign a teacher as it creates a class or offers a subject: the year and the teaching staff. */
export interface TeachingChoice { yearId: string; teachers: { id: string; name: string }[] }

export async function teachingFor(schoolId: string, can: Set<string>, years: { id: string; status: string }[]): Promise<TeachingChoice | null> {
  if (!can.has("school.teaching.manage")) return null;
  const year = years.find((y) => y.status === "ACTIVE") ?? years.find((y) => y.status === "UPCOMING") ?? years[0];
  if (!year) return null;
  const staff = await serverGet<StaffPage>(`/schools/${schoolId}/staff?type=TEACHING&status=ACTIVE&pageSize=100`);
  return { yearId: year.id, teachers: staff.status === "ok" ? staff.data.items.map((s) => ({ id: s.id, name: s.name })) : [] };
}
