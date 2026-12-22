import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { RegistrationStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  DOCUMENT_TYPES,
  identifierKeyOf,
  isSchemeAllowed,
  nameKeyOf,
  rulesFor,
} from './registration-catalogue.js';
import type { RegistrationDetails } from './registration-schemas.js';

/**
 * Who is acting. `registrant` may only touch registrations they own and only
 * while the registration is theirs to edit; `platform` is a platform
 * administrator, whose permission the controller has already checked.
 */
export interface Actor {
  userId: string;
  scope: 'registrant' | 'platform';
}

const EDITABLE: Record<Actor['scope'], RegistrationStatus[]> = {
  registrant: ['DRAFT', 'RETURNED'],
  platform: ['DRAFT', 'RETURNED', 'SUBMITTED', 'IN_REVIEW'],
};
/** Statuses from which a registration is sent for verification. */
const SUBMITTABLE: RegistrationStatus[] = ['DRAFT', 'RETURNED'];

/** Scalar details copied between the request, the row and the submission snapshot. */
const DETAIL_FIELDS = [
  'name', 'schoolType', 'ownershipType', 'countryCode', 'yearEstablished', 'estimatedEnrolment', 'website',
  'region', 'district', 'town', 'addressLine', 'digitalAddress', 'schoolEmail', 'schoolPhone',
  'registrantName', 'registrantEmail', 'registrantPhone', 'registrantRole',
  'adminName', 'adminEmail', 'adminPhone', 'noIdentifierReason',
] as const;
type DetailField = (typeof DETAIL_FIELDS)[number];

/** Contact details are recorded as changed, without their values, in the audit log. */
const PERSONAL_FIELDS = new Set<DetailField>([
  'registrantName', 'registrantEmail', 'registrantPhone', 'registrantRole',
  'adminName', 'adminEmail', 'adminPhone', 'schoolEmail', 'schoolPhone',
]);

/** The least a reviewer needs to identify the school and reach the people behind it. Everything else is optional. */
const REQUIRED_FIELDS: DetailField[] = [
  'name', 'schoolType', 'countryCode', 'schoolPhone',
  'registrantName', 'registrantEmail', 'adminName', 'adminEmail',
];

export const registrationInclude = {
  identifiers: { orderBy: { createdAt: 'asc' } },
  documents: { orderBy: { uploadedAt: 'asc' }, omit: { storageKey: true } },
} satisfies Prisma.SchoolRegistrationInclude;

export type RegistrationRecord = Prisma.SchoolRegistrationGetPayload<{ include: typeof registrationInclude }>;

const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';

@Injectable()
export class RegistrationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Starts a draft. A registrant's draft is theirs; a platform draft has no registrant account. */
  async create(actor: Actor, details: RegistrationDetails = {}) {
    try {
      return await this.prisma.$transaction((tx) => this.createWithin(tx, actor, details));
    } catch (error) {
      throw this.asConflict(error);
    }
  }

  /** `create`, as part of a larger transaction. Duplicate names are refused. */
  async createWithin(tx: Prisma.TransactionClient, actor: Actor, details: RegistrationDetails) {
        const registrant =
          actor.scope === 'registrant'
            ? await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { fullName: true, email: true, schoolId: true } })
            : null;
        // One account, one school: another school needs an account of its own.
        if (registrant?.schoolId) {
          throw new ConflictException({
            statusCode: 409,
            code: 'ACCOUNT_HAS_A_SCHOOL',
            message: 'This account already belongs to a school. Create a separate account to register another.',
          });
        }

        const created = await tx.schoolRegistration.create({
          data: {
            createdByUserId: actor.userId,
            createdByPlatform: actor.scope === 'platform',
            registrantUserId: actor.scope === 'registrant' ? actor.userId : null,
            registrantName: registrant?.fullName,
            registrantEmail: registrant?.email,
          },
          select: { id: true },
        });
        await this.applyDetails(tx, created.id, details, actor, false);
        await this.audit.record(
          {
            type: 'REGISTRATION_CREATED',
            actorUserId: actor.userId,
            registrationId: created.id,
            metadata: { by: actor.scope },
          },
          tx,
        );
        return this.load(created.id, actor, tx);
  }

  /** Registrations the user started themselves. */
  async listMine(userId: string) {
    const rows = await this.prisma.schoolRegistration.findMany({
      where: { registrantUserId: userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, name: true, status: true, countryCode: true, schoolType: true,
        createdAt: true, submittedAt: true, decisionReason: true,
        school: { select: { id: true, status: true } },
      },
    });
    return rows;
  }

  async get(id: string, actor: Actor) {
    return this.load(id, actor);
  }

  async update(id: string, actor: Actor, patch: RegistrationDetails) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await this.load(id, actor, tx);
        this.assertEditable(current.status, actor);
        // Drafts are the registrant's own scratch space; later edits, and any
        // edit by a platform administrator, are recorded.
        const record = current.status !== 'DRAFT' || actor.scope === 'platform';
        await this.applyDetails(tx, id, patch, actor, record);
        return this.load(id, actor, tx);
      });
    } catch (error) {
      throw this.asConflict(error);
    }
  }

  /** Sends a draft or returned registration for verification. */
  async submit(id: string, actor: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.load(id, actor, tx);
      if (!SUBMITTABLE.includes(current.status)) {
        throw new ConflictException({
          statusCode: 409,
          message: `A registration that is ${current.status.toLowerCase().replace('_', ' ')} cannot be submitted`,
          code: 'INVALID_TRANSITION',
        });
      }
      const missing = this.missingForSubmission(current);
      if (missing.length > 0) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: 'The registration is not complete',
          code: 'INCOMPLETE',
          missing,
        });
      }

      // Only one of two concurrent submissions can move the status.
      const { count } = await tx.schoolRegistration.updateMany({
        where: { id, status: current.status },
        data: { status: 'SUBMITTED', submittedAt: new Date(), decidedAt: null, decisionReason: null, reviewerUserId: null },
      });
      if (count !== 1) throw new ConflictException({ statusCode: 409, message: 'Already submitted', code: 'CONCURRENT_CHANGE' });

      const number = (await tx.registrationSubmission.count({ where: { registrationId: id } })) + 1;
      await tx.registrationSubmission.create({
        data: { registrationId: id, number, submittedByUserId: actor.userId, snapshot: this.snapshot(current) },
      });
      await this.audit.record(
        {
          type: 'REGISTRATION_SUBMITTED',
          actorUserId: actor.userId,
          registrationId: id,
          metadata: { submission: number, resubmission: number > 1 },
        },
        tx,
      );
      return this.load(id, actor, tx);
    });
  }

  // --- Reading ---------------------------------------------------------------

  /** A registration the actor may see, or 404. A registrant only sees their own. */
  async load(id: string, actor: Actor, client: Prisma.TransactionClient = this.prisma) {
    const registration = await client.schoolRegistration.findFirst({
      where: { id, ...(actor.scope === 'registrant' ? { registrantUserId: actor.userId } : {}) },
      include: registrationInclude,
    });
    if (!registration) throw new NotFoundException('Registration not found');
    return registration;
  }

  /** Why a registration cannot be submitted yet. Empty when it can. */
  missingForSubmission(registration: RegistrationRecord): string[] {
    const missing: string[] = REQUIRED_FIELDS.filter((field) => !registration[field]);
    for (const { scheme } of registration.identifiers) {
      if (!isSchemeAllowed(scheme, registration.countryCode)) missing.push(`identifiers.${scheme}`);
    }
    const live = registration.documents.filter((d) => !d.removedAt && d.reviewStatus !== 'REJECTED');
    for (const type of rulesFor(registration.countryCode).requiredDocuments) {
      if (!live.some((d) => d.type === type)) missing.push(`documents.${type}`);
    }
    return missing;
  }

  /** Document types still needing an accepted document before approval. */
  unacceptedRequiredDocuments(registration: RegistrationRecord) {
    return rulesFor(registration.countryCode).requiredDocuments.filter(
      (type) => !registration.documents.some((d) => d.type === type && !d.removedAt && d.reviewStatus === 'ACCEPTED'),
    );
  }

  requirements(registration: RegistrationRecord) {
    return rulesFor(registration.countryCode).requiredDocuments.map((type) => {
      const documents = registration.documents.filter((d) => d.type === type && !d.removedAt);
      return {
        type,
        label: DOCUMENT_TYPES[type],
        uploaded: documents.some((d) => d.reviewStatus !== 'REJECTED'),
        accepted: documents.some((d) => d.reviewStatus === 'ACCEPTED'),
      };
    });
  }

  // --- Internals -------------------------------------------------------------

  assertEditable(status: RegistrationStatus, actor: Actor) {
    if (!EDITABLE[actor.scope].includes(status)) {
      throw new ConflictException({
        statusCode: 409,
        message: 'This registration can no longer be edited',
        code: 'NOT_EDITABLE',
        status,
      });
    }
  }

  private snapshot(registration: RegistrationRecord): Prisma.InputJsonObject {
    return {
      details: Object.fromEntries(DETAIL_FIELDS.map((f) => [f, registration[f] ?? null])),
      identifiers: registration.identifiers.map(({ scheme, value, status }) => ({ scheme, value, status })),
      documents: registration.documents
        .filter((d) => !d.removedAt)
        .map(({ id, type, fileName, sha256, sizeBytes }) => ({ id, type, fileName, sha256, sizeBytes })),
    };
  }

  /** Writes details and identifiers, checking duplicates, and audits what changed when asked. */
  private async applyDetails(
    tx: Prisma.TransactionClient,
    id: string,
    patch: RegistrationDetails,
    actor: Actor,
    record: boolean,
  ) {
    const { identifiers, ...fields } = patch;
    const current = await tx.schoolRegistration.findUniqueOrThrow({ where: { id }, include: { identifiers: true } });

    const data: Record<string, unknown> = {};
    const changes: Record<string, { from: unknown; to: unknown } | true> = {};
    for (const field of DETAIL_FIELDS) {
      const value = fields[field];
      if (value !== undefined && value !== current[field]) {
        data[field] = value;
        changes[field] = PERSONAL_FIELDS.has(field) ? true : { from: current[field], to: value };
      }
    }

    if ('name' in data || 'countryCode' in data) {
      const name = (data.name ?? current.name) as string | null;
      const country = (data.countryCode ?? current.countryCode) as string;
      data.nameKey = name ? nameKeyOf(name) : null;
      data.liveKey = name ? `${current.registrantUserId ?? 'platform'}:${country}:${data.nameKey as string}` : null;
      if (data.liveKey) {
        const duplicate = await tx.schoolRegistration.findFirst({
          where: { liveKey: data.liveKey as string, id: { not: id } },
          select: { id: true },
        });
        if (duplicate) {
          throw new ConflictException({
            statusCode: 409,
            code: 'DUPLICATE_REGISTRATION',
            message: 'A registration for a school with this name in this country already exists',
          });
        }
      }
    }
    if (Object.keys(data).length > 0) await tx.schoolRegistration.update({ where: { id }, data });

    if (identifiers !== undefined) {
      const country = (data.countryCode ?? current.countryCode) as string;
      const schemes = new Set<string>();
      for (const { scheme } of identifiers) {
        if (!isSchemeAllowed(scheme, country)) {
          throw new BadRequestException({ statusCode: 400, message: `Unknown or unsupported identifier type "${scheme}" for ${country}`, field: 'identifiers' });
        }
        if (schemes.has(scheme)) {
          throw new BadRequestException({ statusCode: 400, message: `Give each identifier type once ("${scheme}")`, field: 'identifiers' });
        }
        schemes.add(scheme);
      }

      const existing = new Map(current.identifiers.map((i) => [i.scheme, i]));
      const changed: string[] = [];
      for (const gone of current.identifiers.filter((i) => !schemes.has(i.scheme))) {
        await tx.registrationIdentifier.delete({ where: { id: gone.id } });
        changed.push(gone.scheme);
      }
      for (const { scheme, value } of identifiers) {
        const valueKey = identifierKeyOf(value);
        if (!valueKey) throw new BadRequestException({ statusCode: 400, message: 'An identifier needs letters or digits', field: 'identifiers' });
        const liveKey = `${scheme}:${valueKey}`;
        const before = existing.get(scheme);
        if (before?.valueKey === valueKey) continue;

        const duplicate = await tx.registrationIdentifier.findFirst({
          where: { liveKey, registrationId: { not: id } },
          select: { id: true },
        });
        if (duplicate) {
          throw new ConflictException({
            statusCode: 409,
            code: 'DUPLICATE_IDENTIFIER',
            message: `The ${scheme} number ${value} is already part of another registration`,
            scheme,
          });
        }
        if (before) {
          await tx.registrationIdentifier.update({
            where: { id: before.id },
            data: { value, valueKey, liveKey, status: 'UNVERIFIED', verifiedByUserId: null, verifiedAt: null, note: null },
          });
        } else {
          await tx.registrationIdentifier.create({ data: { registrationId: id, scheme, value, valueKey, liveKey } });
        }
        changed.push(scheme);
      }
      if (changed.length > 0) changes.identifiers = { from: null, to: changed.sort() };
    }

    if (record && Object.keys(changes).length > 0) {
      await this.audit.record(
        {
          type: 'REGISTRATION_UPDATED',
          actorUserId: actor.userId,
          registrationId: id,
          metadata: { by: actor.scope, changes: changes as Prisma.InputJsonObject },
        },
        tx,
      );
    }
  }

  /** A unique-constraint race that slipped past the checks above. */
  asConflict(error: unknown) {
    if (isUniqueViolation(error)) {
      return new ConflictException({
        statusCode: 409,
        code: 'DUPLICATE_REGISTRATION',
        message: 'This registration conflicts with an existing one',
      });
    }
    return error;
  }
}
