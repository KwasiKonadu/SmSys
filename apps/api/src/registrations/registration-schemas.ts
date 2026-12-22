import { z } from 'zod';
import { isUsableSlug } from '../schools/slug.js';
import { DOCUMENT_TYPES, OWNERSHIP_TYPES, SCHOOL_TYPES } from './registration-catalogue.js';

/** Trims; an empty string means "clear this field". */
export const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() || null : value),
    schema.nullable().optional(),
  ) as unknown as z.ZodOptional<z.ZodNullable<T>>;

export const text = (max: number, min = 2) => z.string().min(min).max(max);
export const email = z.string().trim().max(254).pipe(z.email('Enter a valid email address'));
export const phone = z.string().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number');

/** Everything a registration holds. All optional while it is a draft. Unknown keys are refused. */
export const registrationDetailsSchema = z
  .object({
    name: optional(text(200)),
    schoolType: optional(z.enum(SCHOOL_TYPES)),
    ownershipType: optional(z.enum(OWNERSHIP_TYPES)),
    countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Use a two-letter country code').optional(),
    yearEstablished: z.number().int().min(1800).max(new Date().getFullYear()).nullable().optional(),
    estimatedEnrolment: z.number().int().min(0).max(200_000).nullable().optional(),
    website: optional(z.url({ protocol: /^https?$/ }).max(300)),
    region: optional(text(100)),
    district: optional(text(100)),
    town: optional(text(100)),
    addressLine: optional(text(300)),
    digitalAddress: optional(text(30)),
    schoolEmail: optional(email),
    schoolPhone: optional(phone),
    registrantName: optional(text(120)),
    registrantEmail: optional(email),
    registrantPhone: optional(phone),
    registrantRole: optional(text(120)),
    adminName: optional(text(120)),
    adminEmail: optional(email),
    adminPhone: optional(phone),
    noIdentifierReason: optional(text(500, 10)),
    /** Replaces the registration's identifiers when present. */
    identifiers: z
      .array(
        z.object({
          scheme: z.string().trim().min(1).max(40),
          value: z.string().trim().min(1).max(60),
        }),
      )
      .max(10)
      .optional(),
  })
  .strict();
export type RegistrationDetails = z.infer<typeof registrationDetailsSchema>;

export const idParams = z.object({ id: z.uuid() });

const reason = z.string().trim().min(10, 'Give a reason of at least 10 characters').max(1000);
const optionalReason = z.string().trim().max(1000).optional();

export const returnSchema = z.object({ reason }).strict();
export const rejectSchema = z.object({ reason }).strict();

export const primaryAdministratorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('registrant') }).strict(),
  z.object({ kind: z.literal('person'), fullName: text(120), email }).strict(),
]);
export type PrimaryAdministratorChoice = z.infer<typeof primaryAdministratorSchema>;

export const approveSchema = z
  .object({ primaryAdministrator: primaryAdministratorSchema, note: optionalReason })
  .strict();

export const verifyIdentifierSchema = z
  .object({ status: z.enum(['VERIFIED', 'REJECTED', 'UNVERIFIED']), note: optionalReason })
  .strict();

export const reviewDocumentSchema = z
  .object({ status: z.enum(['ACCEPTED', 'REJECTED']), note: optionalReason })
  .strict()
  .refine((v) => v.status === 'ACCEPTED' || !!v.note, {
    message: 'Say what is wrong with a rejected document',
    path: ['note'],
  });

export const documentUploadQuery = z.object({
  type: z.enum(Object.keys(DOCUMENT_TYPES) as [keyof typeof DOCUMENT_TYPES, ...(keyof typeof DOCUMENT_TYPES)[]]),
  fileName: z.string().trim().min(1).max(200),
});

export const documentParams = z.object({ id: z.uuid(), documentId: z.uuid() });
export const identifierParams = z.object({ id: z.uuid(), identifierId: z.uuid() });

export const startRegistrationSchema = registrationDetailsSchema;

export const signUpSchema = z
  .object({
    fullName: text(120),
    email,
    password: z.string().min(1).max(512),
  })
  .strict();

export const invitationTokenSchema = z.object({ token: z.string().min(20).max(200) }).strict();
export const activateInvitationSchema = z
  .object({ token: z.string().min(20).max(200), password: z.string().min(1).max(512) })
  .strict();

export const platformListQuery = z.object({
  stage: z
    .enum(['DRAFT', 'SUBMITTED', 'IN_REVIEW', 'RETURNED', 'REJECTED', 'APPROVED', 'SETUP_IN_PROGRESS', 'OPERATIONAL', 'SUSPENDED'])
    .optional(),
  q: z.string().trim().max(100).optional(),
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(),
  schoolType: z.enum(SCHOOL_TYPES).optional(),
  /** Leaves out approved applications: those are schools now, and have their own list. */
  unapproved: z.enum(['true']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type PlatformListQuery = z.infer<typeof platformListQuery>;

export const suspendSchema = z.object({ reason }).strict();
export const reactivateSchema = z.object({ reason: optionalReason }).strict();
export const operationalSchema = z.object({ note: optionalReason }).strict();

const slug = z.string().trim().toLowerCase().refine(isUsableSlug, 'Use 2 to 50 lower-case letters, numbers and hyphens, and not a reserved word');

export const onboardSchoolSchema = z
  .object({
    name: z.string().trim().min(2).max(200),
    slug: optional(slug),
    schoolType: optional(z.enum(SCHOOL_TYPES)),
    countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Use a two-letter country code').default('GH'),
    schoolPhone: optional(phone),
    town: optional(text(100)),
    adminFirstName: z.string().trim().min(1).max(60),
    adminLastName: z.string().trim().min(1).max(60),
    adminEmail: email,
    adminPhone: optional(phone),
  })
  .strict();
export type OnboardSchool = z.output<typeof onboardSchoolSchema>;

export const schoolIdParams = z.object({ schoolId: z.uuid() });
export const slugSchema = z.object({ slug }).strict();
export const schoolListQuery = z.object({ q: z.string().trim().max(100).optional(), status: z.enum(['APPROVED', 'SETUP_IN_PROGRESS', 'OPERATIONAL', 'SUSPENDED']).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1) });
