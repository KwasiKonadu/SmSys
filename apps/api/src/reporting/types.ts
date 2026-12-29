import type { SchoolPermissionKey } from '../access/permission-catalog.js';
import type { SchoolContext } from '../access/school-context.js';
import type { Scope as AttendanceScope } from '../attendance/attendance-support.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { ReportFilters } from './filters.js';

export type Db = Prisma.TransactionClient;

export const CATEGORIES = ['Students', 'Staff', 'Fees', 'Attendance', 'Examinations', 'Procurement', 'Operations'] as const;
export type Category = (typeof CATEGORIES)[number];

/** `code` is a stored state, shown in words. */
export type ColumnType = 'text' | 'code' | 'int' | 'money' | 'decimal' | 'percent' | 'date' | 'datetime';
export interface Column {
  key: string;
  label: string;
  type: ColumnType;
}
export const col = (key: string, label: string, type: ColumnType = 'text'): Column => ({ key, label, type });

export interface Metric {
  label: string;
  value: string | number | null;
}

export interface ReportContext {
  /** The transaction every query of one run reads from, so its figures agree with each other. */
  db: Db;
  school: SchoolContext;
  schoolId: string;
  permissions: Set<string>;
  /** The school's time zone, and the date it is there now. Moments are dated by these, never by the server or browser. */
  timeZone: string;
  today: string;
  attendance: AttendanceScope;
  /** The classes a teacher's attendance view is limited to; null for every class. */
  attendanceUnits: string[] | null;
  /** `r.subject_id` / `r.unit_id` restricted to what a person may see of examinations. */
  examPairs: Prisma.Sql;
}

/** How much of what matched a report actually looked at, for reports that search part of it at a time. */
export interface Coverage {
  complete: boolean;
  batch: number;
  batches: number;
  batchSize: number;
  /** Positions of the first and last searched, newest first; 0 when the batch is past the end. */
  from: number;
  to: number;
  total: number;
  description: string;
}

export interface ReportDefinition {
  key: string;
  name: string;
  description: string;
  category: Category;
  /** All of these are needed. */
  permissions: SchoolPermissionKey[];
  /** Any one of these may stand in for the first of `permissions`. */
  alternatives?: SchoolPermissionKey[];
  /** Also needed to export it. */
  exportPermissions?: SchoolPermissionKey[];
  filters: (keyof ReportFilters)[];
  required?: (keyof ReportFilters)[];
  /** What the date filters refer to, or which date the report is read as at. */
  dateContext: string;
  /** Looking at it is audited. */
  sensitive?: boolean;
  /** Narrowed to the classes or subjects the reader teaches, unless they may see all of them. */
  scope?: 'attendance' | 'exams';
  columns: Column[];
  sort: { column: string; direction: 'asc' | 'desc' };
  /** A column that sorts by another value the query returns, such as a number behind a reference. */
  sortBy?: Record<string, string>;
  /** What this report calls a filter, where the shared name would not say which date or value is meant. */
  labels?: Partial<Record<keyof ReportFilters, string>>;
  /** A file of it begins each row with the school's name. */
  namesSchool?: boolean;
  /**
   * The rows as one SQL query naming every column by its key, plus `_id` (unique, keeps pages stable) and
   * optionally `_studentId` / `_staffId` / `_requestId` for links. Sorting, paging and export are applied around it.
   */
  query?(ctx: ReportContext, filters: ReportFilters): Prisma.Sql | Promise<Prisma.Sql>;
  /** Instead of `query`, for figures a module service already works out. Small results only. */
  rows?(ctx: ReportContext, filters: ReportFilters): Promise<Record<string, unknown>[]>;
  summary?(ctx: ReportContext, filters: ReportFilters): Promise<Metric[]>;
  /** What is missing or left out, so a figure is not read as more than it is. */
  notes?(ctx: ReportContext, filters: ReportFilters): Promise<string[]> | string[];
  coverage?(ctx: ReportContext, filters: ReportFilters): Promise<Coverage>;
}
