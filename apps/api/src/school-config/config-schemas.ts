import { z } from 'zod';
import { email, optional, phone, text } from '../registrations/registration-schemas.js';
import { DATE_FORMATS, isLocale, isTimeZone } from './regional.js';

export const schoolParams = z.object({ schoolId: z.uuid() });
export const schoolIdParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const yearParams = z.object({ schoolId: z.uuid(), yearId: z.uuid() });

/** When an update was made from an older copy, the API refuses it (409 STALE_UPDATE). */
const expectedUpdatedAt = z.iso.datetime().optional();

const date = z.iso.date('Use a date like 2026-09-01');

export const settingsSchema = z
  .object({
    shortName: optional(text(120)),
    motto: optional(text(200)),
    officialEmail: optional(email),
    officialPhone: optional(phone),
    website: optional(z.url({ protocol: /^https?$/ }).max(300)),
    countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Use a two-letter country code').optional(),
    region: optional(text(100)),
    district: optional(text(100)),
    town: optional(text(100)),
    addressLine: optional(text(300)),
    digitalAddress: optional(text(30)),
    timeZone: z.string().trim().refine(isTimeZone, 'Choose a time zone from the list, like Africa/Accra').optional(),
    currencyCode: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, like GHS').optional(),
    locale: z.string().trim().refine(isLocale, 'Use a locale like en-GH').optional(),
    dateFormat: z.enum(DATE_FORMATS).optional(),
    weekStartsOn: z.number().int().min(1).max(7).optional(),
    workingDays: z
      .array(z.number().int().min(1).max(7))
      .min(1, 'Choose at least one working day')
      .transform((days) => [...new Set(days)].sort((a, b) => a - b))
      .optional(),
    usesAcademicPeriods: z.boolean().optional(),
    allowOverlappingYears: z.boolean().optional(),
    yearNaming: z.enum(['SPAN', 'START', 'CUSTOM']).optional(),
    primaryColor: optional(z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a colour like #1a73e8')),
    expectedUpdatedAt,
  })
  .strict();
export type SettingsInput = z.infer<typeof settingsSchema>;

export const yearSchema = z
  .object({
    name: z.string().trim().min(2).max(60).optional(),
    startDate: date,
    endDate: date,
  })
  .strict();
export type YearInput = z.infer<typeof yearSchema>;

export const yearUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(60).optional(),
    startDate: date.optional(),
    endDate: date.optional(),
    expectedUpdatedAt,
  })
  .strict();
export type YearUpdate = z.infer<typeof yearUpdateSchema>;

export const YEAR_ACTIONS = ['schedule', 'unschedule', 'activate', 'complete', 'archive', 'restore'] as const;
export const yearActionSchema = z.object({ expectedUpdatedAt }).strict();

export const periodSchema = z
  .object({ name: z.string().trim().min(2).max(60), startDate: date, endDate: date })
  .strict();
export const periodUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(60).optional(),
    startDate: date.optional(),
    endDate: date.optional(),
    expectedUpdatedAt,
  })
  .strict();

export const kindSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    pluralName: z.string().trim().min(2).max(60).optional(),
    rank: z.number().int().min(0).max(100).optional(),
    yearScoped: z.boolean().default(false),
  })
  .strict();
export const kindUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(60).optional(),
    pluralName: z.string().trim().min(2).max(60).optional(),
    rank: z.number().int().min(0).max(100).optional(),
    yearScoped: z.boolean().optional(),
  })
  .strict();

const code = optional(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,19}$/, 'Use letters, numbers and - . _ / (up to 20)'));
const parentIds = z.array(z.uuid()).max(10);

export const unitSchema = z
  .object({
    kindId: z.uuid(),
    name: z.string().trim().min(1).max(80),
    code,
    academicYearId: z.uuid().optional(),
    parentIds: parentIds.optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();
export const unitUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    code,
    parentIds: parentIds.optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
    status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
    expectedUpdatedAt,
  })
  .strict();
export const structureQuery = z.object({ academicYearId: z.uuid().optional() });

const categoryName = z.string().trim().min(2).max(60);
export const categorySchema = z.object({ name: categoryName }).strict();

export const subjectSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    code,
    description: optional(z.string().max(1000)),
    categoryId: z.uuid().nullable().optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  })
  .strict();
export const subjectUpdateSchema = subjectSchema.partial().extend({ expectedUpdatedAt }).strict();
export const subjectQuery = z.object({
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  unitId: z.uuid().optional(),
});

export const offeringsSchema = z
  .object({
    unitIds: z.array(z.uuid()).min(1, 'Choose at least one').max(100),
    requirement: z.enum(['COMPULSORY', 'ELECTIVE']).default('COMPULSORY'),
  })
  .strict();
export const offeringUpdateSchema = z.object({ requirement: z.enum(['COMPULSORY', 'ELECTIVE']) }).strict();
export const offeringParams = z.object({ schoolId: z.uuid(), offeringId: z.uuid() });

export const historyQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
