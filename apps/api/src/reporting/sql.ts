import { Prisma } from '../generated/prisma/client.js';

export const sql = Prisma.sql;
/** `column = value` as uuid, or nothing to restrict. */
export const eqId = (column: Prisma.Sql, value: string | undefined) => (value ? sql`${column} = ${value}::uuid` : sql`true`);
export const eqEnum = (column: Prisma.Sql, value: string | undefined) => (value ? sql`${column}::text = ${value}` : sql`true`);
export const between = (column: Prisma.Sql, from: string | undefined, to: string | undefined) =>
  and(from ? sql`${column} >= ${from}::date` : sql`true`, to ? sql`${column} <= ${to}::date` : sql`true`);
export const and = (...parts: Prisma.Sql[]) => sql`(${Prisma.join(parts, ' AND ')})`;
export const inIds = (column: Prisma.Sql, ids: string[] | null) =>
  ids === null ? sql`true` : ids.length ? sql`${column} IN (${Prisma.join(ids.map((u) => sql`${u}::uuid`))})` : sql`false`;
/** Restricts a subject column to one of the school's subject categories. */
export const inCategory = (schoolId: string, column: Prisma.Sql, categoryId: string | undefined) =>
  categoryId ? sql`${column} IN (SELECT s.id FROM subjects s WHERE s.school_id = ${schoolId}::uuid AND s.category_id = ${categoryId}::uuid)` : sql`true`;
/** The date a moment (`timestamptz`) falls on in the school's time zone. */
export const localDay = (column: Prisma.Sql, timeZone: string) => sql`(${column} AT TIME ZONE ${timeZone})::date`;
/** A person's name from a table with first_name, other_names and last_name. */
export const personName = (alias: string) => Prisma.raw(`concat_ws(' ', ${alias}.first_name, ${alias}.other_names, ${alias}.last_name)`);
/** Present ÷ (present + absent), one decimal; empty when nothing counts. Entry counts must be grouped. */
export const attendancePercentage = (present: Prisma.Sql, absent: Prisma.Sql) => sql`ROUND(${present} * 100.0 / NULLIF(${present} + ${absent}, 0), 1)`;
