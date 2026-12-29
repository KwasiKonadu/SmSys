import { z } from 'zod';

export const requestParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const lineParams = requestParams.extend({ lineId: z.uuid() });

/** The draft as the person last saw it: a change made from an older copy is refused. */
const expectedUpdatedAt = z.iso.datetime();

/** May run over several lines, but has something to read and no other control characters. */
const prose = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be at most ${max} characters`)
    .regex(/^(?:\P{Cc}|[\n\r\t])*$/u, `${label} cannot contain control characters`);
const oneLine = (label: string, max: number) =>
  z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(
      z
        .string()
        .max(max, `${label} can be at most ${max} characters`)
        .regex(/^\P{Cc}*$/u, `${label} cannot contain control characters`)
        .regex(/[\p{L}\p{N}]/u, `${label} is required`),
    );

const reason = prose('Reason', 2000).regex(/[\p{L}\p{N}]/u, 'Say why this is needed');
const priority = z.enum(['NORMAL', 'HIGH', 'URGENT'], 'Choose Normal, High or Urgent');
const neededBy = z.iso.date('Use a real date').nullable();
const departmentId = z.uuid('Choose a department').nullable();

export const draftSchema = z
  .object({ reason, priority: priority.default('NORMAL'), neededBy: neededBy.optional(), departmentId: departmentId.optional() })
  .strict();
export const draftUpdateSchema = z
  .object({ reason: reason.optional(), priority: priority.optional(), neededBy: neededBy.optional(), departmentId: departmentId.optional(), expectedUpdatedAt })
  .strict();

/** Kept as text end to end. The limits keep any line and total exact. */
const decimal = (places: number, max: number, message: string) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim())
    .pipe(z.string().regex(new RegExp(`^\\d{1,9}(\\.\\d{1,${places}})?$`), message))
    .refine((v) => Number(v) > 0, 'Must be greater than zero')
    .refine((v) => Number(v) <= max, `Can be at most ${max.toLocaleString('en')}`);
const quantity = decimal(3, 1_000_000, 'Use a quantity like 10 or 2.5 (at most three decimals)');
const estimatedUnitCost = decimal(2, 100_000_000, 'Use an amount like 1500 or 1500.50 (at most two decimals)').nullable();
const specifications = prose('Specifications', 1000)
  .nullable()
  .transform((v) => (v === '' ? null : v));

const lineFields = {
  itemId: z.uuid('Choose an item').nullable().optional(),
  description: oneLine('Item', 200).optional(),
  unit: oneLine('Unit', 30).optional(),
  quantity: quantity.optional(),
  specifications: specifications.optional(),
  estimatedUnitCost: estimatedUnitCost.optional(),
  expectedUpdatedAt,
};
export const newLineSchema = z.object({ ...lineFields, quantity }).strict();
export const lineUpdateSchema = z.object(lineFields).strict();
export const stampSchema = z.object({ expectedUpdatedAt }).strict();

const day = z.iso.date('Use a real date').optional();

export const requestQuery = z.object({
  search: z.string().trim().max(100).optional(),
  /** BLOCKED is not a status of its own: it picks the submitted requests that nobody else can approve. */
  status: z.enum(['DRAFT', 'SUBMITTED', 'BLOCKED', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
  priority: priority.optional(),
  /** Days the request was made on, where the school is. */
  createdFrom: day,
  createdTo: day,
  sort: z.enum(['created', 'activity']).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** The school's requests, for those who may see them all. */
export const allRequestsQuery = requestQuery.extend({ departmentId: z.uuid().optional() });

export const cancelSchema = stampSchema.extend({ reason: prose('Reason', 500).nullable().optional().transform((v) => v || null) });

const level = z.number().int().min(1).max(100);
export const approveSchema = z.object({ level, comment: prose('Comment', 1000).nullable().optional().transform((v) => v || null) }).strict();
const why = 'Say why it is rejected';
export const rejectSchema = z.object({ level, comment: z.string(why).pipe(prose('Comment', 1000).regex(/[\p{L}\p{N}]/u, why)) }).strict();

export type AllRequestsQuery = z.infer<typeof allRequestsQuery>;
export type DraftInput = z.infer<typeof draftSchema>;
export type DraftUpdate = z.infer<typeof draftUpdateSchema>;
export type NewLine = z.infer<typeof newLineSchema>;
export type LineUpdate = z.infer<typeof lineUpdateSchema>;
export type RequestQuery = z.infer<typeof requestQuery>;
