import { z } from 'zod';
import { optional, text } from '../registrations/registration-schemas.js';

const date = z.iso.date('Use a date like 2026-09-01');
const uuids = (max = 200) => z.array(z.uuid()).max(max);
const reason = z.string().trim().min(5, 'Give a specific reason (at least 5 characters)').max(500);

/** A score, maximum or percentage: a decimal string or number with at most two decimals. */
export const amount = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === 'number' ? String(v) : v.trim()))
  .pipe(z.string().regex(/^\d{1,5}(\.\d{1,2})?$/, 'Use a number like 45 or 45.5 (at most two decimals)'));

const maxScore = amount.refine((v) => Number(v) > 0 && Number(v) <= 1000, 'The maximum score must be above 0 and at most 1000');
const weight = amount.refine((v) => Number(v) > 0 && Number(v) <= 100, 'The weight is a percentage above 0 and at most 100');

export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const studentParams = z.object({ schoolId: z.uuid(), studentId: z.uuid() });

export const categorySchema = z.object({ name: z.string().trim().min(1, 'A name is required').max(60), description: optional(text(200, 1)) }).strict();
export const categoryUpdateSchema = z.object({ name: z.string().trim().min(1).max(60).optional(), description: optional(text(200, 1)), active: z.boolean().optional() }).strict();

export const bandSchema = z
  .object({
    label: z.string().trim().min(1, 'A grade label is required').max(30),
    description: optional(text(120, 1)),
    minScore: amount,
    gradePoints: z.preprocess((v) => (v === '' ? null : v), amount.nullable().optional()),
    remark: optional(text(200, 1)),
  })
  .strict();
export const gradingSystemSchema = z
  .object({ name: z.string().trim().min(1, 'A name is required').max(60), description: optional(text(200, 1)), bands: z.array(bandSchema).min(1, 'Add at least one grade band').max(30) })
  .strict();
export const gradingUpdateSchema = z.object({ name: z.string().trim().min(1).max(60).optional(), description: optional(text(200, 1)), active: z.boolean().optional() }).strict();
export const gradingVersionSchema = z.object({ bands: z.array(bandSchema).min(1, 'Add at least one grade band').max(30), note: optional(text(200, 1)) }).strict();

export const examTypeSchema = z
  .object({
    name: z.string().trim().min(1, 'A name is required').max(60),
    absentPolicy: z.enum(['ZERO', 'EXCLUDE', 'INCOMPLETE']).default('INCOMPLETE'),
    components: z.array(z.object({ name: z.string().trim().min(1, 'Name every part').max(60), maxScore, weight }).strict()).min(1, 'Add at least one part').max(10),
  })
  .strict();

export const examSchema = z
  .object({
    academicYearId: z.uuid(),
    academicPeriodId: z.uuid().nullable().optional(),
    /** Made from the type and period when left out. */
    name: z.string().trim().min(1, 'A name is required').max(80).optional(),
    examTypeId: z.uuid().optional(),
    description: optional(text(300, 1)),
    startsOn: date.optional(),
    endsOn: date.optional(),
    /** The school's grades when left out. */
    gradingSystemId: z.uuid().nullable().optional(),
    absentPolicy: z.enum(['ZERO', 'EXCLUDE', 'INCOMPLETE']).optional(),
    unitIds: uuids().default([]),
    subjectIds: uuids().default([]),
    /** Start from another examination's components. */
    copyComponentsFrom: z.uuid().optional(),
  })
  .strict()
  .refine((v) => v.name || v.examTypeId, { message: 'A name is required', path: ['name'] });
export const examUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    description: optional(text(300, 1)),
    startsOn: date.optional(),
    endsOn: date.optional(),
    gradingSystemId: z.uuid().nullable().optional(),
    absentPolicy: z.enum(['ZERO', 'EXCLUDE', 'INCOMPLETE']).optional(),
    academicPeriodId: z.uuid().nullable().optional(),
    unitIds: uuids().optional(),
    subjectIds: uuids().optional(),
  })
  .strict();
export const examQuery = z.object({ academicYearId: z.uuid().optional(), academicPeriodId: z.uuid().optional(), status: z.enum(['DRAFT', 'ACTIVE', 'CLOSED']).optional() });

export const componentSchema = z
  .object({ name: z.string().trim().min(1, 'A name is required').max(60), categoryId: z.uuid().nullable().optional(), maxScore, weight, subjectIds: uuids().default([]), sortOrder: z.number().int().min(0).max(1000).optional() })
  .strict();
export const componentUpdateSchema = z
  .object({ name: z.string().trim().min(1).max(60).optional(), categoryId: z.uuid().nullable().optional(), maxScore: maxScore.optional(), weight: weight.optional(), subjectIds: uuids().optional(), sortOrder: z.number().int().min(0).max(1000).optional() })
  .strict();
export const componentParams = z.object({ schoolId: z.uuid(), id: z.uuid(), componentId: z.uuid() });

export const sheetQuery = z.object({ subjectId: z.uuid(), unitId: z.uuid() });
export const scoresSchema = z
  .object({
    subjectId: z.uuid(),
    unitId: z.uuid(),
    entries: z
      .array(
        z
          .object({ enrollmentId: z.uuid(), componentId: z.uuid(), state: z.enum(['ENTERED', 'ABSENT', 'EXEMPT', 'NOT_ENTERED']), score: amount.nullable().optional() })
          .strict(),
      )
      .min(1, 'Nothing to save')
      .max(2000),
  })
  .strict();

export const batchSchema = z.object({ subjectId: z.uuid(), unitId: z.uuid() }).strict();
export const returnSchema = batchSchema.extend({ reason }).strict();
export const correctionSchema = z
  .object({ componentId: z.uuid(), state: z.enum(['ENTERED', 'ABSENT', 'EXEMPT']), score: amount.nullable().optional(), reason })
  .strict();

const filters = {
  examinationId: z.uuid().optional(),
  academicYearId: z.uuid().optional(),
  academicPeriodId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  subjectId: z.uuid().optional(),
  status: z.enum(['INCOMPLETE', 'CALCULATED', 'UNDER_REVIEW', 'APPROVED', 'FINALIZED']).optional(),
};
export const resultQuery = z.object({ ...filters, page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(100) });
export const reportQuery = z.object(filters);
export const exportQuery = z.object({ ...filters, kind: z.enum(['results', 'summary']).default('results') });
export const historyQuery = z.object({ academicYearId: z.uuid().optional() });

export type ExamInput = z.infer<typeof examSchema>;
export type ExamUpdate = z.infer<typeof examUpdateSchema>;
export type ComponentInput = z.infer<typeof componentSchema>;
export type BandInput = z.infer<typeof bandSchema>;
export type ResultQuery = z.infer<typeof resultQuery>;
export type ReportQuery = z.infer<typeof reportQuery>;
export type ExamTypeInput = z.infer<typeof examTypeSchema>;
