import { z } from 'zod';

const expectedUpdatedAt = z.iso.datetime().optional();
const status = z.enum(['ACTIVE', 'INACTIVE']);

export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });

/** One line of text with something to read in it: no control characters, and not punctuation alone. */
const line = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min, `${label} must be at least ${min} characters`)
    .max(max, `${label} can be at most ${max} characters`)
    .regex(/^\P{Cc}*$/u, `${label} cannot contain line breaks or control characters`)
    .regex(/[\p{L}\p{N}]/u, `${label} needs a letter or a number`);

const categoryName = line('Name', 2, 60);
export const categorySchema = z.object({ name: categoryName }).strict();
export const categoryUpdateSchema = z.object({ name: categoryName.optional(), status: status.optional(), expectedUpdatedAt }).strict();

/** Any unit a school uses; runs of spaces are collapsed. */
const unit = z.string().trim().transform((v) => v.replace(/\s+/g, ' ')).pipe(line('Unit', 1, 30));
const description = z
  .string()
  .trim()
  .max(1000, 'Description can be at most 1000 characters')
  .nullable()
  .optional()
  .transform((v) => (v === '' ? null : v));
const itemFields = { name: line('Name', 2, 120), description, categoryId: z.uuid('Choose a category'), unit };

export const itemSchema = z.object(itemFields).strict();
export const itemUpdateSchema = z.object({ ...z.object(itemFields).partial().shape, status: status.optional(), expectedUpdatedAt }).strict();

export const categoryQuery = z.object({ search: z.string().trim().max(100).optional(), status: status.optional() });
export const itemQuery = z.object({
  search: z.string().trim().max(100).optional(),
  categoryId: z.uuid().optional(),
  status: status.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type ItemInput = z.infer<typeof itemSchema>;
export type ItemUpdate = z.infer<typeof itemUpdateSchema>;
export type CategoryUpdate = z.infer<typeof categoryUpdateSchema>;
export type ItemQuery = z.infer<typeof itemQuery>;
