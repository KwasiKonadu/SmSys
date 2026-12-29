import { createHash, randomUUID } from 'node:crypto';
import { Injectable, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import type { Prisma, Staff } from '../generated/prisma/client.js';
import type { StaffStatus } from '../generated/prisma/enums.js';
import { identifierKeyOf } from '../registrations/registration-catalogue.js';
import { matchesSignature } from '../registrations/registration-documents.service.js';
import { assertFresh, changesOf, conflict, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { StorageObjectNotFoundError } from '../storage/document-storage.js';
import type { StaffInput, StaffQuery, StaffUpdate } from './staff-schemas.js';
import { fullName, SENSITIVE_STAFF_FIELDS, StaffSupport, storageUnavailable, uniqueViolation } from './staff-support.js';
import { announce } from '../notifications/announce.js';
import { schoolDate } from '../school-config/business-date.js';

export const PHOTO_MAX_BYTES = 1024 * 1024;
const PHOTO_TYPES = ['image/png', 'image/jpeg'];
const DATE_FIELDS = ['dateOfBirth', 'dateJoined'] as const;
const EDITABLE = [
  'staffNumber', 'firstName', 'otherNames', 'lastName', 'gender', 'dateOfBirth', 'email', 'phone', 'addressLine', 'town',
  'region', 'nationality', 'emergencyContactName', 'emergencyContactPhone', 'staffType', 'designationId', 'dateJoined', 'extra',
] as const;
const LEAVING: StaffStatus[] = ['INACTIVE', 'LEFT', 'ARCHIVED'];

/** What a list or export shows of each person. */
export const listSelect = {
  id: true, staffNumber: true, firstName: true, otherNames: true, lastName: true, gender: true, email: true, phone: true,
  staffType: true, status: true, dateJoined: true, userId: true, photoStorageKey: true, updatedAt: true,
  designation: { select: { id: true, name: true } },
  departments: { select: { department: { select: { id: true, name: true } } } },
} satisfies Prisma.StaffSelect;
type Listed = Prisma.StaffGetPayload<{ select: typeof listSelect }>;

export const presentListed = (s: Listed) => ({
  id: s.id,
  staffNumber: s.staffNumber,
  firstName: s.firstName,
  otherNames: s.otherNames,
  lastName: s.lastName,
  name: fullName(s),
  gender: s.gender,
  email: s.email,
  phone: s.phone,
  staffType: s.staffType,
  status: s.status,
  dateJoined: s.dateJoined ? isoDate(s.dateJoined) : null,
  hasAccount: s.userId !== null,
  hasPhoto: s.photoStorageKey !== null,
  designation: s.designation,
  departments: s.departments.map((d) => d.department).sort((a, b) => a.name.localeCompare(b.name)),
  updatedAt: s.updatedAt,
});

const profileInclude = {
  designation: { select: { id: true, name: true } },
  departments: { select: { department: { select: { id: true, name: true, status: true } } } },
  membership: { select: { user: { select: { id: true, fullName: true, email: true, status: true } }, status: true } },
  headOf: { select: { id: true, name: true } },
  _count: { select: { documents: { where: { removedAt: null } }, teaching: { where: { endedOn: null } } } },
} satisfies Prisma.StaffInclude;
type Profile = Prisma.StaffGetPayload<{ include: typeof profileInclude }>;

const dates = <T extends Record<string, unknown>>(input: T) => {
  const out: Record<string, unknown> = { ...input };
  for (const field of DATE_FIELDS) if (typeof out[field] === 'string') out[field] = toDate(out[field] as string);
  return out;
};

/**
 * Staff records. A profile belongs to one school and exists independently of
 * login accounts. Writes take the school's configuration lock, so a staff
 * number or account is never claimed twice by racing requests, and each change
 * is audited with the actor in the same transaction.
 */
@Injectable()
export class StaffService {
  constructor(private readonly s: StaffSupport) {}

  // --- Reading ------------------------------------------------------------

  where(schoolId: string, q: Partial<StaffQuery>): Prisma.StaffWhereInput {
    const search = q.search?.trim();
    return {
      schoolId,
      ...(q.status ? { status: q.status } : q.scope === 'all' ? {} : { status: { in: ['ACTIVE', 'INACTIVE'] } }),
      ...(q.type && { staffType: q.type }),
      ...(q.designationId && { designationId: q.designationId }),
      ...(q.departmentId && { departments: { some: { departmentId: q.departmentId } } }),
      ...(q.account === 'linked' && { userId: { not: null } }),
      ...(q.account === 'unlinked' && { userId: null }),
      ...(search && {
        OR: [
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { otherNames: { contains: search, mode: 'insensitive' } },
          { staffNumber: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search } },
        ],
      }),
    };
  }

  orderBy(sort: StaffQuery['sort'] | undefined): Prisma.StaffOrderByWithRelationInput[] {
    if (sort === 'number') return [{ staffNumber: { sort: 'asc', nulls: 'last' } }, { lastName: 'asc' }, { id: 'asc' }];
    if (sort === 'joined') return [{ dateJoined: { sort: 'desc', nulls: 'last' } }, { lastName: 'asc' }, { id: 'asc' }];
    return [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }];
  }

  async list(schoolId: string, q: StaffQuery) {
    const where = this.where(schoolId, q);
    const [total, rows] = await Promise.all([
      this.s.prisma.staff.count({ where }),
      this.s.prisma.staff.findMany({
        where,
        select: listSelect,
        orderBy: this.orderBy(q.sort),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
    ]);
    return { items: rows.map(presentListed), total, page: q.page, pageSize: q.pageSize };
  }

  async get(schoolId: string, id: string) {
    const staff = await this.s.prisma.staff.findFirst({ where: { id, schoolId }, include: profileInclude });
    if (!staff) throw notFound('Staff member');
    return this.present(staff);
  }

  private present(staff: Profile) {
    const { photoStorageKey, photoSha256: _sha, photoContentType, photoSizeBytes, photoUpdatedAt, membership, ...rest } = staff;
    return {
      ...rest,
      name: fullName(staff),
      dateOfBirth: staff.dateOfBirth ? isoDate(staff.dateOfBirth) : null,
      dateJoined: staff.dateJoined ? isoDate(staff.dateJoined) : null,
      dateLeft: staff.dateLeft ? isoDate(staff.dateLeft) : null,
      departments: staff.departments.map((d) => d.department).sort((a, b) => a.name.localeCompare(b.name)),
      photo: photoStorageKey ? { contentType: photoContentType, sizeBytes: photoSizeBytes, updatedAt: photoUpdatedAt } : null,
      account: membership
        ? { userId: membership.user.id, fullName: membership.user.fullName, email: membership.user.email, userStatus: membership.user.status, membershipStatus: membership.status, linkedAt: staff.accountLinkedAt }
        : null,
      openAssignments: staff._count.teaching,
      documentCount: staff._count.documents,
    };
  }
  // --- Writing ------------------------------------------------------------

  private async checkReferences(tx: Prisma.TransactionClient, schoolId: string, input: { designationId?: string | null; departmentIds?: string[] }) {
    if (input.designationId) {
      const designation = await tx.staffDesignation.findFirst({ where: { id: input.designationId, schoolId } });
      if (!designation) throw invalid('designationId', 'Choose a designation of this school');
    }
    if (input.departmentIds?.length) {
      const found = await tx.staffDepartment.count({ where: { schoolId, id: { in: input.departmentIds } } });
      if (found !== new Set(input.departmentIds).size) throw invalid('departmentIds', 'Choose departments of this school');
    }
  }

  private async checkNumber(tx: Prisma.TransactionClient, schoolId: string, number: string | null | undefined, exceptId?: string) {
    if (!number) return null;
    const key = identifierKeyOf(number);
    if (!key) throw invalid('staffNumber', 'Use letters or numbers');
    const taken = await tx.staff.findFirst({ where: { schoolId, staffNumberKey: key, ...(exceptId && { id: { not: exceptId } }) }, select: { firstName: true, lastName: true } });
    if (taken) throw conflict('STAFF_NUMBER_TAKEN', `Staff number "${number}" is already used by ${fullName(taken)}`);
    return key;
  }

  /** Creates the record inside the caller's transaction, which holds the school lock. */
  async insert(tx: Prisma.TransactionClient, schoolId: string, actorUserId: string, input: StaffInput) {
    const { departmentIds = [], ...rest } = input;
    await this.checkReferences(tx, schoolId, { ...rest, departmentIds });
    const staffNumberKey = await this.checkNumber(tx, schoolId, rest.staffNumber);
    const staff = await tx.staff.create({
      data: { ...(dates(rest) as object), schoolId, staffNumberKey, createdByUserId: actorUserId, extra: rest.extra ?? {} } as Prisma.StaffUncheckedCreateInput,
    });
    const unique = [...new Set(departmentIds)];
    if (unique.length) await tx.staffDepartmentMember.createMany({ data: unique.map((departmentId) => ({ schoolId, departmentId, staffId: staff.id })) });
    await this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, {
      action: 'created', staffId: staff.id, name: fullName(staff), staffType: staff.staffType, staffNumber: staff.staffNumber, departments: unique.length,
    });
    return staff;
  }

  async create(schoolId: string, actorUserId: string, input: StaffInput) {
    let created: Staff;
    try {
      created = await this.s.write(schoolId, (tx) => this.insert(tx, schoolId, actorUserId, input));
    } catch (error) {
      throw uniqueViolation(error, 'STAFF_NUMBER_TAKEN', 'That staff number is already used');
    }
    return this.get(schoolId, created.id);
  }

  async applyUpdate(tx: Prisma.TransactionClient, schoolId: string, actorUserId: string, id: string, input: StaffUpdate) {
    const { expectedUpdatedAt, ...changes } = input;
    const before = await tx.staff.findFirst({ where: { id, schoolId } });
    if (!before) throw notFound('Staff member');
    assertFresh(before.updatedAt, expectedUpdatedAt);
    await this.checkReferences(tx, schoolId, changes);

    if (changes.staffType === 'NON_TEACHING' && before.staffType === 'TEACHING') {
      const open = await tx.teachingAssignment.count({ where: { staffId: id, endedOn: null } });
      if (open > 0) throw conflict('STAFF_HAS_ASSIGNMENTS', `${before.firstName} has ${open} open teaching assignment(s). End them before changing the category.`, { open });
    }
    let staffNumberKey: string | null | undefined;
    if ('staffNumber' in changes) staffNumberKey = await this.checkNumber(tx, schoolId, changes.staffNumber, id);

    const next = { ...before, ...changes } as Staff;
    if (next.dateLeft && next.dateJoined && next.dateLeft < (changes.dateJoined ? toDate(changes.dateJoined) : next.dateJoined)) {
      throw invalid('dateJoined', 'Date joined cannot be after the date left');
    }
    const data = dates(changes) as Prisma.StaffUncheckedUpdateInput;
    if ('staffNumber' in changes) data.staffNumberKey = staffNumberKey ?? null;
    const diff = changesOf(before as unknown as Record<string, unknown>, Object.fromEntries(EDITABLE.filter((f) => f in changes).map((f) => [f, (changes as Record<string, unknown>)[f]])));
    if (Object.keys(diff).length === 0) return;
    await tx.staff.update({ where: { id }, data });
    const visible = Object.fromEntries(Object.entries(diff).filter(([field]) => !SENSITIVE_STAFF_FIELDS.has(field)));
    await this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, {
      action: 'updated', staffId: id, name: fullName({ ...before, ...changes } as Staff), fields: Object.keys(diff), changes: visible as Prisma.InputJsonObject,
    });
  }

  async update(schoolId: string, actorUserId: string, id: string, input: StaffUpdate) {
    try {
      await this.s.write(schoolId, (tx) => this.applyUpdate(tx, schoolId, actorUserId, id, input));
    } catch (error) {
      throw uniqueViolation(error, 'STAFF_NUMBER_TAKEN', 'That staff number is already used');
    }
    return this.get(schoolId, id);
  }

  /**
   * Moves a person between ACTIVE, INACTIVE, LEFT and ARCHIVED. Leaving ends
   * their open teaching (when asked to) and their headship of departments, in
   * the same transaction. History is never deleted.
   */
  async changeStatus(
    schoolId: string,
    actorUserId: string,
    id: string,
    input: { status: StaffStatus; reason?: string | null; dateLeft?: string | null; endAssignments: boolean; expectedUpdatedAt?: string },
  ) {
    await this.s.write(schoolId, async (tx) => {
      const before = await tx.staff.findFirst({ where: { id, schoolId } });
      if (!before) throw notFound('Staff member');
      assertFresh(before.updatedAt, input.expectedUpdatedAt);
      if (before.status === input.status) throw conflict('STATUS_UNCHANGED', `This person is already ${input.status.toLowerCase()}`);

      const leaving = LEAVING.includes(input.status);
      const stamp = await schoolDate(tx, schoolId);
      if (leaving) {
        const open = await tx.teachingAssignment.findMany({ where: { staffId: id, endedOn: null }, select: { id: true, startedOn: true } });
        if (open.length > 0) {
          if (!input.endAssignments) {
            throw conflict('STAFF_HAS_ASSIGNMENTS', `${before.firstName} has ${open.length} open teaching assignment(s). End them, or confirm they should end with this change.`, { open: open.length });
          }
          for (const row of open) {
            await tx.teachingAssignment.update({ where: { id: row.id }, data: { endedOn: row.startedOn > stamp ? row.startedOn : stamp, endedByUserId: actorUserId } });
          }
          await this.s.record(tx, 'TEACHING_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
            action: 'ended_with_staff_status', staffId: id, name: fullName(before), count: open.length, status: input.status,
          });
        }
        const headed = await tx.staffDepartment.findMany({ where: { schoolId, headStaffId: id }, select: { id: true, name: true } });
        if (headed.length > 0) {
          await tx.staffDepartment.updateMany({ where: { schoolId, headStaffId: id }, data: { headStaffId: null } });
          await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, {
            action: 'head_removed', staffId: id, name: fullName(before), departments: headed.map((d) => d.name),
          });
        }
      }

      let dateLeft: Date | null = null;
      if (input.status === 'LEFT') {
        dateLeft = input.dateLeft ? toDate(input.dateLeft) : before.dateLeft ?? stamp;
        if (before.dateJoined && dateLeft < before.dateJoined) throw invalid('dateLeft', 'The date left cannot be before the date joined');
      } else if (input.status === 'ARCHIVED' || input.status === 'INACTIVE') {
        dateLeft = before.dateLeft;
      }
      await tx.staff.update({
        where: { id },
        data: { status: input.status, dateLeft, archivedAt: input.status === 'ARCHIVED' ? new Date() : null },
      });
      await this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, {
        action: input.status === 'ARCHIVED' ? 'archived' : before.status === 'ARCHIVED' ? 'restored' : 'status_changed',
        staffId: id, name: fullName(before), from: before.status, to: input.status, reason: input.reason ?? null,
      });
    });
    return this.get(schoolId, id);
  }

  /** Only a record that was never used (no teaching, no documents) can be removed; otherwise archive it. */
  async remove(schoolId: string, actorUserId: string, id: string) {
    let photo: string | null = null;
    await this.s.write(schoolId, async (tx) => {
      const staff = await tx.staff.findFirst({ where: { id, schoolId } });
      if (!staff) throw notFound('Staff member');
      const [teaching, documents, heads] = await Promise.all([
        tx.teachingAssignment.count({ where: { staffId: id } }),
        tx.staffDocument.count({ where: { staffId: id } }),
        tx.staffDepartment.count({ where: { headStaffId: id } }),
      ]);
      if (teaching + documents + heads > 0) {
        throw conflict('STAFF_IN_USE', 'This person has teaching, document or department history. Archive the record instead; the history is kept.');
      }
      const requests = await tx.procurementRequest.count({ where: { schoolId, requesterStaffId: id } });
      const decisions = staff.userId ? await tx.procurementDecision.count({ where: { schoolId, decidedByUserId: staff.userId } }) : 0;
      if (requests + decisions > 0) {
        throw conflict('STAFF_IN_USE', 'This person has procurement requests or approval decisions. Archive the record instead; the history is kept.');
      }
      photo = staff.photoStorageKey;
      await tx.staffDepartmentMember.deleteMany({ where: { staffId: id } });
      await tx.staff.delete({ where: { id } });
      await this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, { action: 'deleted', staffId: id, name: fullName(staff), staffNumber: staff.staffNumber });
    });
    if (photo) await this.s.discard(photo);
    return { deleted: true };
  }

  // --- User accounts ------------------------------------------------------

  /** School members who are not yet linked to a staff record. The users are the existing accounts; nothing is created. */
  async accountCandidates(schoolId: string) {
    const memberships = await this.s.prisma.schoolMembership.findMany({
      where: { schoolId, status: 'ACTIVE', user: { status: 'ACTIVE' }, staffProfiles: { none: {} } },
      select: { user: { select: { id: true, fullName: true, email: true } } },
      orderBy: { user: { fullName: 'asc' } },
    });
    return memberships.map((m) => m.user);
  }

  async linkAccount(schoolId: string, actorUserId: string, id: string, userId: string) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const staff = await tx.staff.findFirst({ where: { id, schoolId } });
        if (!staff) throw notFound('Staff member');
        if (staff.userId === userId) return;
        if (staff.userId) throw conflict('ACCOUNT_ALREADY_LINKED', 'This staff record is already linked to an account. Unlink it first.');
        const membership = await tx.schoolMembership.findFirst({ where: { schoolId, userId }, select: { status: true, user: { select: { fullName: true, status: true } } } });
        if (!membership || membership.status !== 'ACTIVE') throw invalid('userId', 'That person is not an active member of this school');
        if (membership.user.status !== 'ACTIVE') throw invalid('userId', 'That account is not active');
        const other = await tx.staff.findFirst({ where: { schoolId, userId }, select: { firstName: true, lastName: true } });
        if (other) throw conflict('ACCOUNT_IN_USE', `That account is already linked to ${fullName(other)}`);
        await tx.staff.update({ where: { id }, data: { userId, accountLinkedAt: new Date() } });
        await announce(tx, [{ schoolId, type: 'staff.account_linked', dedupeKey: `staff.linked:${id}:${randomUUID()}`, actorUserId, userId }]);
      await this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, { action: 'account_linked', staffId: id, name: fullName(staff), accountUserId: userId });
      });
    } catch (error) {
      throw uniqueViolation(error, 'ACCOUNT_IN_USE', 'That account is already linked to a staff record');
    }
    return this.get(schoolId, id);
  }

  async unlinkAccount(schoolId: string, actorUserId: string, id: string) {
    await this.s.write(schoolId, async (tx) => {
      const staff = await tx.staff.findFirst({ where: { id, schoolId } });
      if (!staff) throw notFound('Staff member');
      if (!staff.userId) return;
      await tx.staff.update({ where: { id }, data: { userId: null, accountLinkedAt: null } });
      await this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, { action: 'account_unlinked', staffId: id, name: fullName(staff), accountUserId: staff.userId });
    });
    return this.get(schoolId, id);
  }

  // --- Photograph ---------------------------------------------------------

  async setPhoto(schoolId: string, actorUserId: string, id: string, bytes: unknown, contentType: string | undefined) {
    if (!contentType || !PHOTO_TYPES.includes(contentType) || !Buffer.isBuffer(bytes)) throw new UnsupportedMediaTypeException('Upload a PNG or JPEG image');
    if (bytes.length === 0 || bytes.length > PHOTO_MAX_BYTES) throw new PayloadTooLargeException('The photograph must be an image of at most 1 MiB');
    if (!matchesSignature(contentType, bytes)) throw new UnsupportedMediaTypeException('The file is not a valid PNG or JPEG image');
    if (!(await this.s.prisma.staff.findFirst({ where: { id, schoolId }, select: { id: true } }))) throw notFound('Staff member');

    const key = `schools/${schoolId}/staff/${id}/photo/${randomUUID()}`;
    try {
      await this.s.storage.put(key, bytes, { contentType });
    } catch (error) {
      this.s.logger.error(`Could not store a photograph: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    let previous: string | null = null;
    try {
      await this.s.write(schoolId, async (tx) => {
        const staff = await tx.staff.findFirst({ where: { id, schoolId } });
        if (!staff) throw notFound('Staff member');
        previous = staff.photoStorageKey;
        await tx.staff.update({
          where: { id },
          data: { photoStorageKey: key, photoContentType: contentType, photoSizeBytes: bytes.length, photoSha256: createHash('sha256').update(bytes).digest('hex'), photoUpdatedAt: new Date() },
        });
        await this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, { action: previous ? 'photo_replaced' : 'photo_added', staffId: id, name: fullName(staff) });
      });
    } catch (error) {
      await this.s.discard(key);
      throw error;
    }
    if (previous) await this.s.discard(previous);
    return this.get(schoolId, id);
  }

  async removePhoto(schoolId: string, actorUserId: string, id: string) {
    let previous: string | null = null;
    await this.s.write(schoolId, async (tx) => {
      const staff = await tx.staff.findFirst({ where: { id, schoolId } });
      if (!staff) throw notFound('Staff member');
      if (!staff.photoStorageKey) throw notFound('Photograph');
      previous = staff.photoStorageKey;
      await tx.staff.update({ where: { id }, data: { photoStorageKey: null, photoContentType: null, photoSizeBytes: null, photoSha256: null, photoUpdatedAt: null } });
      await this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, { action: 'photo_removed', staffId: id, name: fullName(staff) });
    });
    if (previous) await this.s.discard(previous);
    return this.get(schoolId, id);
  }

  async photo(schoolId: string, id: string) {
    const staff = await this.s.prisma.staff.findFirst({ where: { id, schoolId }, select: { photoStorageKey: true, photoContentType: true, photoSizeBytes: true, photoSha256: true } });
    if (!staff?.photoStorageKey || !staff.photoContentType) throw notFound('Photograph');
    let data: Buffer;
    try {
      data = await this.s.storage.get(staff.photoStorageKey);
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) throw notFound('Photograph');
      this.s.logger.error(`Could not read a photograph: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    if (data.length !== staff.photoSizeBytes || createHash('sha256').update(data).digest('hex') !== staff.photoSha256) {
      throw conflict('PHOTO_CORRUPT', 'The photograph cannot be shown');
    }
    return { data, contentType: staff.photoContentType, version: staff.photoSha256!.slice(0, 16) };
  }
}
