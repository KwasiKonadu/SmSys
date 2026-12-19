import { z } from 'zod';
import { optional, text } from '../registrations/registration-schemas.js';

const date = z.iso.date('Use a date like 2026-09-01');
const reason = z.string().trim().min(5, 'Give a specific reason (at least 5 characters)').max(500);

export const schoolParams = z.object({ schoolId: z.uuid() });
export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const studentParams = z.object({ schoolId: z.uuid(), studentId: z.uuid() });

export const COUNTS = ['PRESENT', 'ABSENT', 'EXCLUDED'] as const;

export const settingsSchema = z.object({ mode: z.enum(['DAILY', 'SESSION']) }).strict();

export const statusSchema = z
  .object({ name: z.string().trim().min(1, 'A name is required').max(40), description: optional(text(200, 1)), countsAs: z.enum(COUNTS), sortOrder: z.number().int().min(0).max(1000).optional() })
  .strict();
export const statusUpdateSchema = z
  .object({ name: z.string().trim().min(1).max(40).optional(), description: optional(text(200, 1)), countsAs: z.enum(COUNTS).optional(), active: z.boolean().optional(), sortOrder: z.number().int().min(0).max(1000).optional() })
  .strict();

export const sessionSchema = z.object({ name: z.string().trim().min(1, 'A name is required').max(40), sortOrder: z.number().int().min(0).max(1000).optional() }).strict();
export const sessionUpdateSchema = z.object({ name: z.string().trim().min(1).max(40).optional(), active: z.boolean().optional(), sortOrder: z.number().int().min(0).max(1000).optional() }).strict();

export const closureSchema = z.object({ date, reason: z.string().trim().min(1, 'A reason is required').max(120) }).strict();

export const registerSchema = z
  .object({ academicYearId: z.uuid(), unitId: z.uuid(), date, sessionId: z.uuid().optional(), responsibleStaffId: z.uuid().optional() })
  .strict();

export const registerQuery = z.object({
  academicYearId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  sessionId: z.uuid().optional(),
  status: z.enum(['DRAFT', 'SUBMITTED', 'REOPENED', 'OPEN']).optional(),
  from: date.optional(),
  to: date.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const markSchema = z
  .object({
    entries: z
      .array(z.object({ enrollmentId: z.uuid(), statusId: z.uuid().nullable(), remark: z.string().trim().max(200).nullable().optional() }).strict())
      .min(1)
      .max(500),
  })
  .strict();

export const markAllSchema = z
  .object({ statusId: z.uuid(), enrollmentIds: z.array(z.uuid()).min(1).max(500).optional(), onlyUnmarked: z.boolean().default(true) })
  .strict();

export const submitSchema = z.object({ confirmIncomplete: z.boolean().optional() }).strict();
export const reopenSchema = z.object({ reason }).strict();
export const correctionSchema = z
  .object({ enrollmentId: z.uuid(), statusId: z.uuid(), remark: z.string().trim().max(200).nullable().optional(), reason })
  .strict();

export const reportQuery = z.object({
  academicYearId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  sessionId: z.uuid().optional(),
  from: date.optional(),
  to: date.optional(),
  by: z.enum(['unit', 'date', 'year', 'session']).default('unit'),
  minAbsences: z.coerce.number().int().min(1).max(500).default(3),
});

export const historyQuery = z.object({ academicYearId: z.uuid().optional(), from: date.optional(), to: date.optional() });

export const exportQuery = z.object({
  kind: z.enum(['summary', 'entries']).default('summary'),
  academicYearId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  sessionId: z.uuid().optional(),
  from: date.optional(),
  to: date.optional(),
  by: z.enum(['unit', 'date', 'year', 'session']).default('unit'),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type RegisterQuery = z.infer<typeof registerQuery>;
export type ReportQuery = z.infer<typeof reportQuery>;
export type MarkInput = z.infer<typeof markSchema>;
