import { identifierKeyOf, nameKeyOf } from '../../../registrations/registration-catalogue.js';
import { nameOf } from '../../../students/student-support.js';
import type { Context } from '../adapter.js';

export const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const isoOf = (date: Date) => date.toISOString().slice(0, 10);

/** Remembers a reading for the rest of the batch: the same year or class is named on thousands of lines. */
export async function once<T>(c: Context, key: string, read: () => Promise<T>): Promise<T> {
  if (!c.pending.has(key)) c.pending.set(key, await read());
  return c.pending.get(key) as T;
}

export async function findStudent(c: Context, admissionNumber: unknown) {
  return c.tx.student.findFirst({
    where: { schoolId: c.school.schoolId, admissionKey: identifierKeyOf(String(admissionNumber)) },
    include: { person: true },
  });
}

export const findYear = (c: Context, name: string) =>
  once(c, `year:${nameKeyOf(name)}`, async () => {
    const years = await c.tx.academicYear.findMany({ where: { schoolId: c.school.schoolId } });
    return years.find((y) => nameKeyOf(y.name) === nameKeyOf(name)) ?? null;
  });

/** A class by its name or code, among those valid in the year. Ambiguity is reported, not guessed. */
export async function findUnit(c: Context, yearId: string, name: string) {
  const units = await once(c, `units:${yearId}`, () =>
    c.tx.structureUnit.findMany({ where: { schoolId: c.school.schoolId, OR: [{ academicYearId: null }, { academicYearId: yearId }] } }),
  );
  const key = nameKeyOf(name);
  const found = units.filter((u) => nameKeyOf(u.name) === key || (u.code !== null && nameKeyOf(u.code) === key));
  if (found.length === 1) return { unit: found[0] };
  return { problem: found.length ? `Several classes are called "${name}"; use the class code` : `There is no class called "${name}" in that year` };
}

/** The one enrolment a row refers to, among a student's in a year. */
export async function enrolmentIn(c: Context, studentId: string, yearId: string, unitName: string | undefined) {
  let unitId: string | undefined;
  if (unitName) {
    const found = await findUnit(c, yearId, unitName);
    if (!found.unit) return { problem: found.problem! };
    unitId = found.unit.id;
  }
  const rows = await c.tx.enrollment.findMany({
    where: { schoolId: c.school.schoolId, studentId, academicYearId: yearId, ...(unitId && { unitId }) },
    include: { unit: true, year: true },
  });
  if (rows.length === 1) return { enrollment: rows[0] };
  return { problem: rows.length ? 'The student has several enrolments in that year; give the class' : 'The student is not enrolled there in that year' };
}

export const label = (student: { person: { firstName: string; otherNames?: string | null; lastName: string } }) => nameOf(student.person);
