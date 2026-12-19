import { z } from 'zod';
import { exportFilters } from './export/datasets.js';

export const IMPORT_TYPES = ['STUDENTS', 'GUARDIANS', 'STAFF', 'ENROLLMENTS', 'FEE_CONFIGURATIONS', 'FEE_ASSIGNMENTS', 'FEE_PAYMENTS', 'ATTENDANCE', 'EXAM_SCORES'] as const;
const type = z.enum(IMPORT_TYPES);
const heading = z.string().min(1).max(2000);

export const schoolParams = z.object({ schoolId: z.uuid() });
export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const rowParams = z.object({ schoolId: z.uuid(), id: z.uuid(), number: z.coerce.number().int().min(2) });
export const pageQuery = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) });
export const uploadQuery = z.object({ type, fileName: z.string().min(1).max(200) });
export const rowsQuery = pageQuery.extend({ show: z.enum(['all', 'problems', 'create', 'update', 'skip']).default('all') });

const mapping = z
  .object({
    fields: z.record(z.string().max(60), heading),
    values: z.record(z.string().max(60), z.record(z.string().max(100), z.string().max(100))).optional(),
    extra: z.array(z.string().max(40)).max(20).optional(),
  })
  .strict();
export const mapSchema = z
  .object({
    mapping,
    mode: z.enum(['CREATE_ONLY', 'SAFE_UPDATE', 'HISTORICAL']),
    options: z.object({ dateFormat: z.enum(['DMY', 'MDY']).optional(), submitRegisters: z.boolean().optional() }).strict().default({}),
  })
  .strict();
export const rowSchema = z
  .object({
    values: z.record(heading, z.string().max(2000)).optional(),
    decision: z.object({ action: z.enum(['CREATE', 'USE', 'SKIP']), id: z.uuid().optional() }).strict().nullable().optional(),
  })
  .strict()
  .refine((v) => v.values !== undefined || v.decision !== undefined, { message: 'Give a correction or a decision', path: ['values'] });
export const approveSchema = z.object({ revision: z.number().int().min(1), confirm: z.literal(true, { message: 'Confirm that these records should be written' }) }).strict();
export const templateSchema = z.object({ type, name: z.string().trim().min(2).max(60), mapping }).strict();
export const templateQuery = z.object({ type: type.optional() });
export const exportSchema = z
  .object({ kind: z.string().min(2).max(30), format: z.enum(['CSV', 'XLSX', 'ZIP']), filters: exportFilters.default({}) })
  .strict();
