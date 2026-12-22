import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { chooseSlug } from '../schools/slug.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { RegistrationStatus, SchoolStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegistrationQueries } from '../registrations/registration-queries.service.js';
import { RegistrationReviewService } from '../registrations/registration-review.service.js';
import type { PlatformListQuery } from '../registrations/registration-schemas.js';
import { RegistrationsService } from '../registrations/registrations.service.js';
import { SchoolLifecycleService } from '../schools/school-lifecycle.service.js';

const REGISTRATION_STAGES: RegistrationStatus[] = ['DRAFT', 'SUBMITTED', 'IN_REVIEW', 'RETURNED', 'REJECTED'];
const SCHOOL_STAGES: SchoolStatus[] = ['APPROVED', 'SETUP_IN_PROGRESS', 'OPERATIONAL', 'SUSPENDED'];

/** A registrant's unsubmitted draft is theirs alone; the platform sees drafts it made itself. */
const VISIBLE_TO_PLATFORM: Prisma.SchoolRegistrationWhereInput = {
  OR: [{ status: { not: 'DRAFT' } }, { createdByPlatform: true }],
};

/**
 * The platform's view of every registration and school. One list serves both:
 * a registration's stage is its status until it is approved, then its school's.
 */
@Injectable()
export class PlatformQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registrations: RegistrationsService,
    private readonly review: RegistrationReviewService,
    private readonly lifecycle: SchoolLifecycleService,
    private readonly views: RegistrationQueries,
    private readonly audit: AuditService,
  ) {}

  /** Every school with its administrator, for the platform's front page, with the counts above it. */
  async schools({ q, status, page }: { q?: string; status?: SchoolStatus; page: number }) {
    const pageSize = 25;
    const where: Prisma.SchoolWhereInput = {
      ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' as const } }, { slug: { contains: q.toLowerCase() } }] } : {}),
      ...(status ? { status } : {}),
    };
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const [total, active, added, awaitingReview, matching, rows] = await Promise.all([
      this.prisma.school.count(),
      this.prisma.school.count({ where: { status: 'OPERATIONAL' } }),
      this.prisma.school.count({ where: { createdAt: { gte: monthStart } } }),
      this.prisma.schoolRegistration.count({ where: { status: { in: ['SUBMITTED', 'IN_REVIEW'] } } }),
      this.prisma.school.count({ where }),
      this.prisma.school.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, name: true, slug: true, status: true, createdAt: true, primaryAdministratorUserId: true,
          registration: { select: { id: true, schoolPhone: true, adminName: true, adminEmail: true } },
        },
      }),
    ]);
    const primaryIds = rows.flatMap((r) => (r.primaryAdministratorUserId ? [r.primaryAdministratorUserId] : []));
    const people = new Map((await this.prisma.user.findMany({ where: { id: { in: primaryIds } }, select: { id: true, fullName: true, email: true } })).map((u) => [u.id, u]));
    return {
      stats: { total, active, inactive: total - active, newThisMonth: added },
      awaitingReview,
      page,
      pageSize,
      total: matching,
      items: rows.map(({ registration, primaryAdministratorUserId, ...school }) => {
        const primary = primaryAdministratorUserId ? people.get(primaryAdministratorUserId) : undefined;
        return {
          ...school,
          registrationId: registration?.id ?? null,
          phone: registration?.schoolPhone ?? null,
          administrator: primary
            ? { name: primary.fullName, email: primary.email, accepted: true }
            : { name: registration?.adminName ?? null, email: registration?.adminEmail ?? null, accepted: false },
        };
      }),
    };
  }

  /** Changes a school's address. Old links stop working, so only the platform may. */
  async renameSchool(schoolId: string, slug: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const school = await tx.school.findUnique({ where: { id: schoolId }, select: { slug: true } });
      if (!school) throw new NotFoundException('School not found');
      if (school.slug === slug) return { slug };
      await tx.school.update({ where: { id: schoolId }, data: { slug: await chooseSlug(tx, '', slug) } });
      await this.audit.record({ type: 'SCHOOL_PROFILE_UPDATED', actorUserId, schoolId, metadata: { slug: { from: school.slug, to: slug } } }, tx);
      return { slug };
    });
  }

  async list(query: PlatformListQuery) {
    const and: Prisma.SchoolRegistrationWhereInput[] = [VISIBLE_TO_PLATFORM];
    if (query.stage) {
      if (REGISTRATION_STAGES.includes(query.stage as RegistrationStatus)) {
        and.push({ status: query.stage as RegistrationStatus });
      } else if (SCHOOL_STAGES.includes(query.stage as SchoolStatus)) {
        and.push({ status: 'APPROVED', school: { is: { status: query.stage as SchoolStatus } } });
      } else {
        and.push({ status: 'APPROVED' });
      }
    }
    if (query.unapproved) and.push({ status: { not: 'APPROVED' } });
    if (query.country) and.push({ countryCode: query.country });
    if (query.schoolType) and.push({ schoolType: query.schoolType });
    if (query.q) {
      const q = query.q;
      and.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { registrantName: { contains: q, mode: 'insensitive' } },
          { registrantEmail: { contains: q, mode: 'insensitive' } },
          { adminEmail: { contains: q, mode: 'insensitive' } },
          { region: { contains: q, mode: 'insensitive' } },
          { district: { contains: q, mode: 'insensitive' } },
          { identifiers: { some: { valueKey: { contains: q.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '') || '\u0000' } } } },
        ],
      });
    }
    const where: Prisma.SchoolRegistrationWhereInput = { AND: and };

    const [total, rows] = await Promise.all([
      this.prisma.schoolRegistration.count({ where }),
      this.prisma.schoolRegistration.findMany({
        where,
        orderBy: [{ submittedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true, name: true, status: true, countryCode: true, schoolType: true, region: true, district: true,
          registrantName: true, submittedAt: true, createdAt: true, createdByPlatform: true,
          school: { select: { id: true, status: true } },
        },
      }),
    ]);

    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: rows.map(({ school, ...row }) => ({
        ...row,
        stage: school ? school.status : row.status,
        schoolId: school?.id ?? null,
      })),
    };
  }

  /** Everything a reviewer needs about one registration. */
  async detail(id: string, reviewerUserId: string) {
    const actor = { userId: reviewerUserId, scope: 'platform' as const };
    const registration = await this.registrations.get(id, actor);
    const base = await this.views.registrantView(id, actor);

    const userIds = [
      registration.registrantUserId,
      registration.reviewerUserId,
      ...registration.documents.flatMap((d) => [d.uploadedByUserId, d.reviewedByUserId]),
      ...registration.identifiers.map((i) => i.verifiedByUserId),
    ].filter((v): v is string => !!v);
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(userIds)] } },
      select: { id: true, fullName: true, email: true },
    });
    const nameOf = (userId: string | null) => users.find((u) => u.id === userId)?.fullName ?? null;

    const [school, pendingInvitation, duplicates] = await Promise.all([
      registration.schoolId
        ? this.prisma.school.findUnique({
            where: { id: registration.schoolId },
            select: {
              id: true, name: true, slug: true, status: true, statusReason: true, statusChangedAt: true,
              statusBeforeSuspension: true, primaryAdministratorUserId: true,
            },
          })
        : null,
      registration.schoolId
        ? this.prisma.schoolInvitation.findFirst({
            where: { schoolId: registration.schoolId, acceptedAt: null, revokedAt: null },
            orderBy: { createdAt: 'desc' },
            select: { email: true, fullName: true, expiresAt: true },
          })
        : null,
      this.possibleDuplicates(registration),
    ]);

    const administrator = school?.primaryAdministratorUserId
      ? await this.prisma.user.findUnique({
          where: { id: school.primaryAdministratorUserId },
          select: { id: true, fullName: true, email: true },
        })
      : null;

    return {
      ...base,
      registrantAccount: users.find((u) => u.id === registration.registrantUserId) ?? null,
      reviewer: registration.reviewerUserId ? { id: registration.reviewerUserId, fullName: nameOf(registration.reviewerUserId) } : null,
      identifiers: base.identifiers.map((i, index) => ({
        ...i,
        verifiedBy: nameOf(registration.identifiers[index].verifiedByUserId),
      })),
      documents: base.documents.map((d) => ({
        ...d,
        uploadedBy: nameOf(d.uploadedByUserId),
        reviewedBy: nameOf(d.reviewedByUserId),
      })),
      approvalBlockers: registration.status === 'IN_REVIEW' ? this.review.blockers(registration) : null,
      possibleDuplicates: duplicates,
      school: school && {
        ...school,
        primaryAdministrator: administrator,
        pendingInvitation,
        setup: await this.lifecycle.checklist(school.id),
      },
    };
  }

  /** Other registrations that look like this one. A hint to the reviewer, never a block. */
  private async possibleDuplicates(registration: Awaited<ReturnType<RegistrationsService['get']>>) {
    const matches: Prisma.SchoolRegistrationWhereInput[] = [];
    if (registration.nameKey) matches.push({ nameKey: registration.nameKey, countryCode: registration.countryCode });
    if (registration.registrantEmail) matches.push({ registrantEmail: registration.registrantEmail });
    if (registration.adminEmail) matches.push({ adminEmail: registration.adminEmail });
    if (registration.identifiers.length > 0) {
      matches.push({ identifiers: { some: { valueKey: { in: registration.identifiers.map((i) => i.valueKey) } } } });
    }
    if (matches.length === 0) return [];

    const others = await this.prisma.schoolRegistration.findMany({
      where: { id: { not: registration.id }, OR: matches, AND: [VISIBLE_TO_PLATFORM] },
      take: 10,
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, status: true, countryCode: true, nameKey: true, registrantEmail: true, adminEmail: true },
    });
    return others.map((o) => ({
      id: o.id,
      name: o.name,
      status: o.status,
      because: [
        o.nameKey && o.nameKey === registration.nameKey && o.countryCode === registration.countryCode && 'same name',
        o.registrantEmail && o.registrantEmail === registration.registrantEmail && 'same registrant email',
        o.adminEmail && o.adminEmail === registration.adminEmail && 'same administrator email',
      ].filter(Boolean) as string[],
    }));
  }

  /** The lifecycle and audit history of a registration and, once approved, its school. */
  async history(id: string, reviewerUserId: string) {
    const registration = await this.registrations.get(id, { userId: reviewerUserId, scope: 'platform' });
    const events = await this.prisma.auditEvent.findMany({
      where: { OR: [{ registrationId: id }, ...(registration.schoolId ? [{ schoolId: registration.schoolId }] : [])] },
      orderBy: { occurredAt: 'asc' },
      select: {
        id: true, type: true, occurredAt: true, metadata: true,
        actor: { select: { id: true, fullName: true } },
        user: { select: { id: true, fullName: true } },
      },
    });
    const submissions = await this.prisma.registrationSubmission.findMany({
      where: { registrationId: id },
      orderBy: { number: 'asc' },
      select: {
        number: true, submittedAt: true, outcome: true, decidedAt: true, decisionReason: true,
      },
    });
    return {
      events: events.map(({ actor, user, ...event }) => ({ ...event, actor, subject: user })),
      submissions,
    };
  }

  /** Statistics and operational summaries for the platform dashboard. */
  async dashboard() {
    const now = new Date();
    const since = new Date(now.getTime() - 30 * 24 * 60 * 60_000);

    const [registrations, schools, oldest, pendingDocuments, noAdministrator, pendingInvitations, expiredInvitations, submitted, approved, rejected, activity] =
      await Promise.all([
        this.prisma.schoolRegistration.groupBy({ by: ['status'], where: VISIBLE_TO_PLATFORM, _count: true }),
        this.prisma.school.groupBy({ by: ['status'], _count: true }),
        this.prisma.schoolRegistration.findFirst({
          where: { status: 'SUBMITTED' },
          orderBy: { submittedAt: 'asc' },
          select: { id: true, name: true, submittedAt: true },
        }),
        this.prisma.registrationDocument.count({
          where: { removedAt: null, reviewStatus: 'PENDING', registration: { status: { in: ['SUBMITTED', 'IN_REVIEW'] } } },
        }),
        this.prisma.school.count({ where: { primaryAdministratorUserId: null } }),
        this.prisma.schoolInvitation.count({ where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: now } } }),
        this.prisma.schoolInvitation.count({ where: { acceptedAt: null, revokedAt: null, expiresAt: { lte: now } } }),
        this.prisma.registrationSubmission.count({ where: { submittedAt: { gte: since } } }),
        this.prisma.registrationSubmission.count({ where: { outcome: 'APPROVED', decidedAt: { gte: since } } }),
        this.prisma.registrationSubmission.count({ where: { outcome: 'REJECTED', decidedAt: { gte: since } } }),
        this.prisma.auditEvent.findMany({
          where: { OR: [{ registrationId: { not: null } }, { schoolId: { not: null } }] },
          orderBy: { occurredAt: 'desc' },
          take: 10,
          select: {
            id: true, type: true, occurredAt: true, registrationId: true, schoolId: true,
            actor: { select: { fullName: true } },
            registration: { select: { id: true, name: true } },
            school: { select: { registration: { select: { id: true, name: true } } } },
          },
        }),
      ]);

    const count = <K extends string>(rows: { status: K; _count: number }[], key: K) =>
      rows.find((r) => r.status === key)?._count ?? 0;
    return {
      registrations: {
        draft: count(registrations, 'DRAFT'),
        submitted: count(registrations, 'SUBMITTED'),
        inReview: count(registrations, 'IN_REVIEW'),
        returned: count(registrations, 'RETURNED'),
        rejected: count(registrations, 'REJECTED'),
        approved: count(registrations, 'APPROVED'),
      },
      schools: {
        total: schools.reduce((sum, r) => sum + r._count, 0),
        approved: count(schools, 'APPROVED'),
        setupInProgress: count(schools, 'SETUP_IN_PROGRESS'),
        operational: count(schools, 'OPERATIONAL'),
        suspended: count(schools, 'SUSPENDED'),
      },
      attention: {
        awaitingReview: count(registrations, 'SUBMITTED'),
        oldestWaiting: oldest,
        documentsAwaitingReview: pendingDocuments,
        schoolsWithoutAdministrator: noAdministrator,
        invitationsPending: pendingInvitations,
        invitationsExpired: expiredInvitations,
      },
      last30Days: { submissions: submitted, approvals: approved, rejections: rejected },
      recentActivity: activity.map((e) => {
        const registration = e.registration ?? e.school?.registration ?? null;
        return {
          id: e.id,
          type: e.type,
          occurredAt: e.occurredAt,
          actor: e.actor?.fullName ?? null,
          registrationId: registration?.id ?? null,
          schoolName: registration?.name ?? null,
        };
      }),
    };
  }
}
