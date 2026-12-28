import { z } from 'zod';
import { email, optional, phone, text } from '../registrations/registration-schemas.js';
import { latestDateAnywhere } from '../school-config/business-date.js';

const expectedUpdatedAt = z.iso.datetime().optional();
const date = z.iso.date('Use a date like 2026-09-01');
const past = date.refine((d) => d < latestDateAnywhere(), 'Date of birth must be in the past');

export const schoolParams = z.object({ schoolId: z.uuid() });
export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const documentParams = z.object({ schoolId: z.uuid(), id: z.uuid(), documentId: z.uuid() });
export const suspensionParams = z.object({ schoolId: z.uuid(), id: z.uuid(), suspensionId: z.uuid() });
export const relationParams = z.object({ schoolId: z.uuid(), id: z.uuid(), relationId: z.uuid() });
export const personParams = z.object({ schoolId: z.uuid(), personId: z.uuid() });

export const STUDENT_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED', 'ARCHIVED'] as const;
export const OUTCOMES = ['PROMOTE', 'REPEAT', 'TRANSFER', 'WITHDRAW', 'GRADUATE'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** A flat set of short, school-defined facts ("House": "Blue"). */
const extra = z
  .record(z.string().trim().min(1).max(40), z.string().trim().max(200))
  .refine((value) => Object.keys(value).length <= 20, 'At most 20 additional fields');

const name = (label: string) => z.string().trim().min(1, `${label} is required`).max(80);
const admissionNumber = optional(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,29}$/, 'Use letters, numbers and - . _ / (up to 30)'));

/** Identity and contact details, shared by students and guardians. */
const personFields = {
  firstName: name('First name'),
  otherNames: optional(text(120, 1)),
  lastName: name('Last name'),
  displayName: optional(text(80, 1)),
  gender: optional(z.enum(['FEMALE', 'MALE', 'OTHER'])),
  dateOfBirth: optional(past),
  nationality: optional(text(80)),
  email: optional(email),
  phone: optional(phone),
  altPhone: optional(phone),
  addressLine: optional(text(300)),
  town: optional(text(100)),
  region: optional(text(100)),
  postalAddress: optional(text(300)),
  occupation: optional(text(120)),
};
export const PERSON_FIELDS = Object.keys(personFields) as (keyof typeof personFields)[];

const studentFields = {
  admissionNumber,
  registeredOn: optional(date),
  previousSchool: optional(text(200)),
  previousSchoolNotes: optional(text(500)),
  transferInfo: optional(text(500)),
  extra: extra.optional(),
};
export const STUDENT_FIELDS = Object.keys(studentFields) as (keyof typeof studentFields)[];

/** Only a first and last name are needed; the rest can be completed later. */
export const studentSchema = z
  .object({ ...personFields, ...studentFields, status: z.enum(['DRAFT', 'ACTIVE']).optional() })
  .strict();
export type StudentInput = z.infer<typeof studentSchema>;

export const studentUpdateSchema = z
  .object({ ...z.object({ ...personFields, ...studentFields }).partial().shape, expectedUpdatedAt })
  .strict();
export type StudentUpdate = z.infer<typeof studentUpdateSchema>;

export const studentStatusSchema = z
  .object({
    status: z.enum(STUDENT_STATUSES),
    reason: optional(text(300)),
    /** Leaving (graduated, withdrawn, transferred) ends the running enrolments; it must be asked for. */
    endEnrollments: z.boolean().default(false),
    expectedUpdatedAt,
  })
  .strict();

export const studentQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(STUDENT_STATUSES).optional(),
  gender: z.enum(['FEMALE', 'MALE', 'OTHER']).optional(),
  /** Has (yes) or has no (no) running enrolment; with a year or class, in that year or class. */
  enrolled: z.enum(['yes', 'no']).optional(),
  academicYearId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  /** `current` hides archived students and leavers unless a status is asked for. */
  scope: z.enum(['current', 'all']).default('current'),
  sort: z.enum(['name', 'number', 'registered']).default('name'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type StudentQuery = z.infer<typeof studentQuery>;

// --- Guardians ---

const responsibilities = {
  isPrimaryContact: z.boolean().optional(),
  isEmergencyContact: z.boolean().optional(),
  hasFinancialResponsibility: z.boolean().optional(),
  canCollectStudent: z.boolean().optional(),
  hasEducationalResponsibility: z.boolean().optional(),
};
export const RESPONSIBILITY_FIELDS = Object.keys(responsibilities) as (keyof typeof responsibilities)[];
const relationship = {
  relationshipType: z.enum(['PARENT', 'GUARDIAN', 'OTHER']),
  relationshipLabel: optional(text(60)),
  ...responsibilities,
  extra: extra.optional(),
  note: optional(text(300)),
};

/** Links an existing person (`personId`) or creates one (`person`) and links them. Exactly one. */
export const guardianSchema = z
  .object({
    personId: z.uuid().optional(),
    person: z.object(personFields).strict().optional(),
    ...relationship,
    startedOn: date.optional(),
  })
  .strict()
  .refine((v) => (v.personId === undefined) !== (v.person === undefined), {
    message: 'Choose an existing person or give the new person’s details',
    path: ['personId'],
  });
export type GuardianInput = z.infer<typeof guardianSchema>;

export const guardianUpdateSchema = z
  .object({
    ...z.object(relationship).partial().shape,
    /** Changes the person's own details, which are shared by every student they are linked to. */
    person: z.object(personFields).partial().strict().optional(),
    expectedUpdatedAt,
  })
  .strict();
export const guardianEndSchema = z.object({ endedOn: date.optional(), expectedUpdatedAt }).strict();
export const suspensionSchema = z
  .object({ reason: z.string().trim().min(3, 'Give the reason').max(500), startsOn: date, endsOn: date.nullable().optional() })
  .strict()
  .refine((v) => !v.endsOn || v.endsOn >= v.startsOn, { path: ['endsOn'], message: 'The last day cannot be before the first' });
export const guardianListQuery = z.object({ includeEnded: z.stringbool().default(false) });
export const peopleQuery = z.object({ search: z.string().trim().min(2).max(100) });

// --- Documents ---

export const DOCUMENT_CATEGORIES = ['Birth certificate', 'Medical', 'Previous school record', 'Identification', 'Other'] as const;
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

// --- Enrolment ---

export const enrollSchema = z
  .object({
    academicYearId: z.uuid(),
    unitId: z.uuid(),
    enrolledOn: date.optional(),
    rollNumber: optional(text(20, 1)),
    placementNote: optional(text(300)),
  })
  .strict();
export const placementSchema = z
  .object({
    /** A different unit is a change of class and is recorded as such. */
    unitId: z.uuid().optional(),
    rollNumber: optional(text(20, 1)),
    placementNote: optional(text(300)),
    note: optional(text(300)),
    expectedUpdatedAt,
  })
  .strict();
export const endEnrollmentSchema = z
  .object({
    outcome: z.enum(['TRANSFER', 'WITHDRAW', 'GRADUATE']),
    endedOn: date.optional(),
    note: optional(text(300)),
    expectedUpdatedAt,
  })
  .strict();
export const enrollmentQuery = z.object({
  studentId: z.uuid().optional(),
  academicYearId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  status: z.enum(['ACTIVE', 'PROMOTED', 'REPEATED', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED']).optional(),
  /** `current` is the running enrolments. */
  state: z.enum(['current', 'ended', 'all']).default('current'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

// --- Progression ---

export const progressionQuery = z.object({
  sourceYearId: z.uuid(),
  sourceUnitId: z.uuid().optional(),
  targetYearId: z.uuid().optional(),
});
export const progressionSchema = z
  .object({
    sourceYearId: z.uuid(),
    sourceUnitId: z.uuid().optional(),
    targetYearId: z.uuid().optional(),
    /** The date the new enrolments begin and the old ones end. Defaults to today. */
    effectiveOn: date.optional(),
    note: optional(text(300)),
    decisions: z
      .array(
        z
          .object({
            enrollmentId: z.uuid(),
            outcome: z.enum(OUTCOMES),
            targetUnitId: z.uuid().optional(),
            note: optional(text(300)),
          })
          .strict(),
      )
      .min(1, 'Choose at least one student')
      .max(500),
  })
  .strict();
export type ProgressionInput = z.infer<typeof progressionSchema>;

export const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  studentId: z.uuid().optional(),
});
export const reportQuery = z.object({ academicYearId: z.uuid().optional() });

export const electivesSchema = z.object({ subjectIds: z.array(z.uuid()).max(60) }).strict();
