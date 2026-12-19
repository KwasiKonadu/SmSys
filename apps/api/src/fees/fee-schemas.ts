import { z } from 'zod';
import { optional, text } from '../registrations/registration-schemas.js';

const date = z.iso.date('Use a date like 2026-09-01');

export const schoolParams = z.object({ schoolId: z.uuid() });
export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const studentParams = z.object({ schoolId: z.uuid(), studentId: z.uuid() });
export const enrollmentParams = z.object({ schoolId: z.uuid(), enrollmentId: z.uuid() });

/**
 * Money arrives as a decimal string ("1500.50"), or as a number with at most two decimals, and is
 * never turned into a float: it is checked as text and kept as text until the database's NUMERIC.
 */
export const money = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === 'number' ? String(v) : v.trim()))
  .pipe(z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use an amount like 1500 or 1500.50 (at most two decimals)'))
  .refine((v) => Number(v) > 0, 'The amount must be greater than zero');

export const PAYMENT_STATUSES = ['UNPAID', 'PARTIALLY_PAID', 'PAID', 'REVERSED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

const name = z.string().trim().min(1, 'A name is required').max(120);
const reason = z.string().trim().min(5, 'Give a specific reason (at least 5 characters)').max(500);

export const configurationSchema = z
  .object({
    academicYearId: z.uuid(),
    name,
    description: optional(text(300, 1)),
    amount: money,
    unitIds: z.array(z.uuid()).min(1, 'Choose at least one class').max(200),
  })
  .strict();

export const configurationUpdateSchema = z
  .object({
    name: name.optional(),
    description: optional(text(300, 1)),
    amount: money.optional(),
    unitIds: z.array(z.uuid()).min(1, 'Choose at least one class').max(200).optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
    expectedUpdatedAt: z.iso.datetime().optional(),
  })
  .strict();

export const configurationQuery = z.object({
  academicYearId: z.uuid().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

export const methodSchema = z.object({ name: z.string().trim().min(1).max(60), sortOrder: z.number().int().min(0).max(1000).optional() }).strict();
export const methodUpdateSchema = z
  .object({ name: z.string().trim().min(1).max(60).optional(), sortOrder: z.number().int().min(0).max(1000).optional(), status: z.enum(['ACTIVE', 'INACTIVE']).optional() })
  .strict();

export const bulkSchema = z
  .object({ academicYearId: z.uuid(), enrollmentIds: z.array(z.uuid()).min(1, 'Choose at least one enrolment').max(2000) })
  .strict();

export const previewQuery = z.object({
  academicYearId: z.uuid(),
  unitId: z.uuid().optional(),
  configurationId: z.uuid().optional(),
  /** Which enrolments to consider: those without a fee yet (default), or all of them. */
  show: z.enum(['unassigned', 'all']).default('unassigned'),
});

export const correctionSchema = z
  .object({
    reason,
    /** Take the fee away without a replacement (the enrolment can be given a fee later). */
    withdraw: z.boolean().optional(),
    /** The fee that replaces it; by default the one that applies to the enrolment's class now. */
    replacementConfigurationId: z.uuid().optional(),
  })
  .strict();

export const assignmentQuery = z.object({
  academicYearId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  configurationId: z.uuid().optional(),
  studentId: z.uuid().optional(),
  status: z.enum(PAYMENT_STATUSES).optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const paymentSchema = z
  .object({
    amount: money,
    currency: z.string().trim().toUpperCase().length(3).optional(),
    paidOn: date.optional(),
    methodId: z.uuid(),
    reference: optional(text(80, 1)),
    payerName: optional(text(120, 1)),
    notes: optional(text(300, 1)),
    /** A client-chosen value (a UUID is ideal) that makes repeating this request harmless. */
    idempotencyKey: z.string().trim().min(8).max(100).optional(),
    /** The reversed payment this one replaces. Optional, and only ever set when recording. */
    replacesPaymentId: z.uuid().optional(),
    /** Confirms that an identical payment recorded moments ago is a genuine second one. */
    confirmDuplicate: z.boolean().optional(),
  })
  .strict();

export const reversalSchema = z.object({ reason }).strict();

export const paymentQuery = z.object({
  academicYearId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  configurationId: z.uuid().optional(),
  studentId: z.uuid().optional(),
  methodId: z.uuid().optional(),
  from: date.optional(),
  to: date.optional(),
  /** `reversed`, `valid`, or both. */
  state: z.enum(['all', 'valid', 'reversed']).default('all'),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const summaryQuery = z.object({ academicYearId: z.uuid().optional() });

export const exportQuery = z.object({
  kind: z.enum(['assignments', 'payments']).default('assignments'),
  studentId: z.uuid().optional(),
  academicYearId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  configurationId: z.uuid().optional(),
  status: z.enum(PAYMENT_STATUSES).optional(),
  from: date.optional(),
  to: date.optional(),
  state: z.enum(['all', 'valid', 'reversed']).default('all'),
});

export const historyQuery = z.object({
  assignmentId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export type ConfigurationInput = z.infer<typeof configurationSchema>;
export type ConfigurationUpdate = z.infer<typeof configurationUpdateSchema>;
export type PaymentInput = z.infer<typeof paymentSchema>;
export type AssignmentQuery = z.infer<typeof assignmentQuery>;
export type PaymentQuery = z.infer<typeof paymentQuery>;
