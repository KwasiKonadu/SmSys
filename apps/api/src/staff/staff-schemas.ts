import { z } from 'zod';
import { email, optional, phone, text } from '../registrations/registration-schemas.js';
import { latestDateAnywhere } from '../school-config/business-date.js';

const expectedUpdatedAt = z.iso.datetime().optional();
const date = z.iso.date('Use a date like 2026-09-01');

export const schoolParams = z.object({ schoolId: z.uuid() });
export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const documentParams = z.object({ schoolId: z.uuid(), id: z.uuid(), documentId: z.uuid() });
export const departmentMemberParams = z.object({ schoolId: z.uuid(), id: z.uuid(), staffId: z.uuid() });

export const STAFF_STATUSES = ['ACTIVE', 'INACTIVE', 'LEFT', 'ARCHIVED'] as const;
export const STAFF_TYPES = ['TEACHING', 'NON_TEACHING'] as const;

/** A flat set of short, school-defined facts ("Union membership": "GNAT"). */
const extra = z
  .record(z.string().trim().min(1).max(40), z.string().trim().max(200))
  .refine((value) => Object.keys(value).length <= 20, 'At most 20 additional fields');

const staffNumber = optional(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,29}$/, 'Use letters, numbers and - . _ / (up to 30)'));
const name = (label: string) => z.string().trim().min(1, `${label} is required`).max(80);

const fields = {
  staffNumber,
  firstName: name('First name'),
  otherNames: optional(text(120, 1)),
  lastName: name('Last name'),
  gender: optional(z.enum(['FEMALE', 'MALE', 'OTHER'])),
  dateOfBirth: optional(date.refine((d) => d < latestDateAnywhere(), 'Date of birth must be in the past')),
  email: optional(email),
  phone: optional(phone),
  addressLine: optional(text(300)),
  town: optional(text(100)),
  region: optional(text(100)),
  nationality: optional(text(80)),
  emergencyContactName: optional(text(120)),
  emergencyContactPhone: optional(phone),
  staffType: z.enum(STAFF_TYPES),
  designationId: z.uuid().nullable().optional(),
  dateJoined: optional(date),
  extra: extra.optional(),
};

/** Only a name and whether the person teaches are needed; everything else may be filled in later. */
export const staffSchema = z
  .object({ ...fields, staffType: fields.staffType.default('TEACHING'), departmentIds: z.array(z.uuid()).max(20).optional() })
  .strict();
export type StaffInput = z.infer<typeof staffSchema>;

export const staffUpdateSchema = z
  .object({ ...z.object(fields).partial().shape, expectedUpdatedAt })
  .strict();
export type StaffUpdate = z.infer<typeof staffUpdateSchema>;

export const staffStatusSchema = z
  .object({
    status: z.enum(STAFF_STATUSES),
    reason: optional(text(300)),
    dateLeft: optional(date),
    /** Ending open teaching assignments is part of leaving; it must be asked for. */
    endAssignments: z.boolean().default(false),
    expectedUpdatedAt,
  })
  .strict();

export const staffQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(STAFF_STATUSES).optional(),
  type: z.enum(STAFF_TYPES).optional(),
  departmentId: z.uuid().optional(),
  designationId: z.uuid().optional(),
  account: z.enum(['linked', 'unlinked']).optional(),
  /** `current` hides archived staff and those who have left, unless a status is asked for. */
  scope: z.enum(['current', 'all']).default('current'),
  sort: z.enum(['name', 'number', 'joined']).default('name'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type StaffQuery = z.infer<typeof staffQuery>;

export const accountSchema = z.object({ userId: z.uuid() }).strict();
export const departmentSetSchema = z.object({ departmentIds: z.array(z.uuid()).max(20) }).strict();

const label = z.string().trim().min(2).max(60);
export const designationSchema = z.object({ name: label, status: z.enum(['ACTIVE', 'INACTIVE']).optional() }).strict();
export const designationUpdateSchema = designationSchema.partial().extend({ expectedUpdatedAt }).strict();

export const departmentSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: optional(z.string().max(500)),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
    headStaffId: z.uuid().nullable().optional(),
  })
  .strict();
export const departmentUpdateSchema = departmentSchema.partial().extend({ expectedUpdatedAt }).strict();
export const departmentMemberSchema = z.object({ staffId: z.uuid() }).strict();

export const DOCUMENT_CATEGORIES = ['Qualification', 'Certificate', 'Identification', 'Employment', 'Other'] as const;
export const documentUploadQuery = z.object({
  category: z.string().trim().min(2).max(60),
  title: z.string().trim().min(2).max(120),
  fileName: z.string().min(1).max(200),
  issuedOn: date.optional(),
  expiresOn: date.optional(),
});
export const documentUpdateSchema = z
  .object({
    category: z.string().trim().min(2).max(60).optional(),
    title: z.string().trim().min(2).max(120).optional(),
    issuedOn: optional(date),
    expiresOn: optional(date),
    expectedUpdatedAt,
  })
  .strict();
export const documentListQuery = z.object({ includeRemoved: z.stringbool().default(false) });

export const assignmentSchema = z
  .object({
    staffId: z.uuid(),
    academicYearId: z.uuid(),
    /** Whole classes or other units, for example a class teacher. */
    unitIds: z.array(z.uuid()).max(50).default([]),
    /** Subject offerings. Each carries its own unit. */
    offeringIds: z.array(z.uuid()).max(50).default([]),
    startedOn: date.optional(),
    note: optional(text(300)),
  })
  .strict()
  .refine((value) => value.unitIds.length + value.offeringIds.length > 0, {
    message: 'Choose at least one class or subject offering',
    path: ['offeringIds'],
  });
export type AssignmentInput = z.infer<typeof assignmentSchema>;

export const assignmentUpdateSchema = z
  .object({ startedOn: date.optional(), note: optional(text(300)), expectedUpdatedAt })
  .strict();
export const assignmentEndSchema = z.object({ endedOn: date.optional(), expectedUpdatedAt }).strict();
export const assignmentQuery = z.object({
  academicYearId: z.uuid().optional(),
  staffId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  offeringId: z.uuid().optional(),
  subjectId: z.uuid().optional(),
  state: z.enum(['open', 'ended', 'all']).default('open'),
});
export const teachingViewQuery = z.object({ academicYearId: z.uuid(), state: z.enum(['open', 'ended', 'all']).default('open') });

export const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  staffId: z.uuid().optional(),
});
export const reportQuery = z.object({ academicYearId: z.uuid().optional() });
