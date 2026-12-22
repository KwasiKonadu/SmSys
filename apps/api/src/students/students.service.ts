import { createHash, randomUUID } from 'node:crypto';
import { Injectable, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { StudentStatus } from '../generated/prisma/enums.js';
import { identifierKeyOf } from '../registrations/registration-catalogue.js';
import { matchesSignature } from '../registrations/registration-documents.service.js';
import { assertFresh, changesOf, conflict, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { StorageObjectNotFoundError } from '../storage/document-storage.js';
import { storageUnavailable, uniqueViolation } from '../staff/staff-support.js';
import { PERSON_FIELDS, STUDENT_FIELDS, type StudentInput, type StudentQuery, type StudentUpdate } from './student-schemas.js';
import { nameOf, SENSITIVE_PERSON_FIELDS, StudentSupport } from './student-support.js';
import { schoolDate } from '../school-config/business-date.js';

export const PHOTO_MAX_BYTES = 1024 * 1024;
const PHOTO_TYPES = ['image/png', 'image/jpeg'];
const LEAVERS = ['GRADUATED', 'WITHDRAWN', 'TRANSFERRED'] as const;
const LEAVER_OUTCOME = { GRADUATED: 'GRADUATED', WITHDRAWN: 'WITHDRAWN', TRANSFERRED: 'TRANSFERRED' } as const;
const DATE_FIELDS = ['dateOfBirth', 'registeredOn'] as const;

export const listSelect = {
  id: true, admissionNumber: true, status: true, registeredOn: true, photoStorageKey: true, updatedAt: true,
  person: { select: { firstName: true, otherNames: true, lastName: true, displayName: true, gender: true, dateOfBirth: true, email: true, phone: true, town: true } },
  enrollments: {
    where: { status: 'ACTIVE' },
    select: { id: true, year: { select: { id: true, name: true } }, unit: { select: { id: true, name: true } } },
    orderBy: { enrolledOn: 'desc' },
  },
} satisfies Prisma.StudentSelect;
type Listed = Prisma.StudentGetPayload<{ select: typeof listSelect }>;

export const presentListed = (s: Listed) => ({
  id: s.id,
  admissionNumber: s.admissionNumber,
  status: s.status,
  name: nameOf(s.person),
  firstName: s.person.firstName,
  otherNames: s.person.otherNames,
  lastName: s.person.lastName,
  displayName: s.person.displayName,
  gender: s.person.gender,
  dateOfBirth: s.person.dateOfBirth ? isoDate(s.person.dateOfBirth) : null,
  email: s.person.email,
  phone: s.person.phone,
  town: s.person.town,
  registeredOn: s.registeredOn ? isoDate(s.registeredOn) : null,
  hasPhoto: s.photoStorageKey !== null,
  enrollments: s.enrollments.map((e) => ({ id: e.id, academicYear: e.year, unit: e.unit })),
  updatedAt: s.updatedAt,
});

const profileInclude = {
  person: true,
  _count: { select: { documents: { where: { removedAt: null } }, guardians: { where: { endedOn: null } }, enrollments: true } },
  enrollments: {
    where: { status: 'ACTIVE' },
    select: { id: true, enrolledOn: true, year: { select: { id: true, name: true } }, unit: { select: { id: true, name: true } } },
  },
} satisfies Prisma.StudentInclude;
type Profile = Prisma.StudentGetPayload<{ include: typeof profileInclude }>;

const dates = (input: Record<string, unknown>) => {
  const out = { ...input };
  for (const field of DATE_FIELDS) if (typeof out[field] === 'string') out[field] = toDate(out[field]);
  return out;
};
const pick = (source: Record<string, unknown>, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((k) => k in source).map((k) => [k, source[k]]));

/**
 * Student records. A student is a permanent identity: the person details live
 * in `people` (shared with guardians), the school-specific record in
 * `students`. Neither says anything about a class or year: placement is an
 * enrolment. Writes take the school's lock so admission numbers are never
 * claimed twice, and every change is audited with the actor.
 */
@Injectable()
export class StudentsService {
  constructor(private readonly s: StudentSupport) {}

  // --- Reading ---

  where(schoolId: string, q: Partial<StudentQuery>): Prisma.StudentWhereInput {
    const search = q.search?.trim();
    const running = { status: 'ACTIVE' as const, ...(q.academicYearId && { academicYearId: q.academicYearId }), ...(q.unitId && { unitId: q.unitId }) };
    const placed = Boolean(q.academicYearId || q.unitId);
    return {
      schoolId,
      ...(q.status ? { status: q.status } : q.scope === 'all' ? {} : { status: { in: ['DRAFT', 'ACTIVE', 'INACTIVE'] } }),
      ...(q.gender && { person: { gender: q.gender } }),
      ...(placed || q.enrolled ? { enrollments: q.enrolled === 'no' ? { none: running } : { some: running } } : {}),
      ...(search && {
        OR: [
          { admissionNumber: { contains: search, mode: 'insensitive' } },
          { person: { OR: [
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
            { otherNames: { contains: search, mode: 'insensitive' } },
            { displayName: { contains: search, mode: 'insensitive' } },
            { email: { contains: search, mode: 'insensitive' } },
            { phone: { contains: search } },
          ] } },
        ],
      }),
    };
  }

  orderBy(sort: StudentQuery['sort'] | undefined): Prisma.StudentOrderByWithRelationInput[] {
    if (sort === 'number') return [{ admissionNumber: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }];
    if (sort === 'registered') return [{ registeredOn: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }];
    return [{ person: { lastName: 'asc' } }, { person: { firstName: 'asc' } }, { id: 'asc' }];
  }

  async list(schoolId: string, q: StudentQuery) {
    const where = this.where(schoolId, q);
    const [total, rows] = await Promise.all([
      this.s.prisma.student.count({ where }),
      this.s.prisma.student.findMany({ where, select: listSelect, orderBy: this.orderBy(q.sort), skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return { items: rows.map(presentListed), total, page: q.page, pageSize: q.pageSize };
  }

  async get(schoolId: string, id: string) {
    const student = await this.s.prisma.student.findFirst({ where: { id, schoolId }, include: profileInclude });
    if (!student) throw notFound('Student');
    return this.present(student);
  }

  private present(student: Profile) {
    const { person, photoStorageKey, photoContentType, photoSizeBytes, photoUpdatedAt, photoSha256: _sha, admissionKey: _key, ...rest } = student;
    const { id: personId, schoolId: _s, createdByUserId: _c, createdAt: _ca, updatedAt: _ua, ...details } = person;
    return {
      ...rest,
      ...details,
      personId,
      name: nameOf(person),
      dateOfBirth: person.dateOfBirth ? isoDate(person.dateOfBirth) : null,
      registeredOn: student.registeredOn ? isoDate(student.registeredOn) : null,
      photo: photoStorageKey ? { contentType: photoContentType, sizeBytes: photoSizeBytes, updatedAt: photoUpdatedAt } : null,
      currentEnrollments: student.enrollments.map((e) => ({ id: e.id, enrolledOn: isoDate(e.enrolledOn), academicYear: e.year, unit: e.unit })),
      guardianCount: student._count.guardians,
      documentCount: student._count.documents,
      enrollmentCount: student._count.enrollments,
      enrollments: undefined,
      _count: undefined,
    };
  }

  // --- Writing ---

  private async checkNumber(tx: Prisma.TransactionClient, schoolId: string, number: string | null | undefined, exceptId?: string) {
    if (!number) return null;
    const key = identifierKeyOf(number);
    if (!key) throw invalid('admissionNumber', 'Use letters or numbers');
    const taken = await tx.student.findFirst({
      where: { schoolId, admissionKey: key, ...(exceptId && { id: { not: exceptId } }) },
      select: { person: { select: { firstName: true, lastName: true } } },
    });
    if (taken) throw conflict('ADMISSION_NUMBER_TAKEN', `Admission number "${number}" is already used by ${nameOf(taken.person)}`);
    return key;
  }

  /**
   * The next free number for a year, such as 2026-0007: one past the highest of that shape, stepping over any
   * that was typed or imported and reads the same. The caller holds the school lock.
   */
  private async nextNumber(tx: Prisma.TransactionClient, schoolId: string, year: number) {
    const [row] = await tx.$queryRaw<{ highest: number | null }[]>`
      SELECT max(substring(admission_number FROM '^[0-9]{4}-([0-9]{1,9})$')::int) AS highest
      FROM students WHERE school_id = ${schoolId}::uuid AND admission_number LIKE ${`${year}-%`}`;
    for (let n = (row?.highest ?? 0) + 1; ; n++) {
      const admissionNumber = `${year}-${String(n).padStart(4, '0')}`;
      const admissionKey = identifierKeyOf(admissionNumber);
      if (!(await tx.student.findFirst({ where: { schoolId, admissionKey }, select: { id: true } }))) return { admissionNumber, admissionKey };
    }
  }

  /** Creates the person and student inside the caller's transaction, which holds the school lock. */
  async insert(tx: Prisma.TransactionClient, schoolId: string, actorUserId: string, input: StudentInput) {
    const { status: requested, ...rest } = input;
    const status: StudentStatus = requested ?? 'ACTIVE';
    const personData = dates(pick(rest, PERSON_FIELDS)) as Prisma.PersonUncheckedCreateInput;
    const studentData = dates(pick(rest, STUDENT_FIELDS)) as Record<string, unknown>;
    const today = await schoolDate(tx, schoolId);
    // Numbers are given by the school's system. One that comes with the record, as from an import, is kept.
    const number = rest.admissionNumber
      ? { admissionNumber: rest.admissionNumber, admissionKey: await this.checkNumber(tx, schoolId, rest.admissionNumber) }
      : await this.nextNumber(tx, schoolId, (rest.registeredOn ? toDate(rest.registeredOn) : today).getUTCFullYear());
    const person = await tx.person.create({ data: { ...personData, schoolId, createdByUserId: actorUserId } });
    const student = await tx.student.create({
      data: {
        ...(studentData as object), ...number, extra: rest.extra ?? {}, schoolId, personId: person.id, status,
        registeredOn: rest.registeredOn ? toDate(rest.registeredOn) : status === 'DRAFT' ? null : today, createdByUserId: actorUserId,
      } as Prisma.StudentUncheckedCreateInput,
    });
    await this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, {
      action: 'created', studentId: student.id, name: nameOf(person), admissionNumber: student.admissionNumber, status,
    });
    return student.id;
  }

  async create(schoolId: string, actorUserId: string, input: StudentInput) {
    let id: string;
    try {
      id = await this.s.write(schoolId, (tx) => this.insert(tx, schoolId, actorUserId, input));
    } catch (error) {
      throw uniqueViolation(error, 'ADMISSION_NUMBER_TAKEN', 'That admission number is already used');
    }
    return this.get(schoolId, id);
  }

  async applyUpdate(tx: Prisma.TransactionClient, schoolId: string, actorUserId: string, id: string, input: StudentUpdate) {
    const { expectedUpdatedAt, ...changes } = input;
    const before = await tx.student.findFirst({ where: { id, schoolId }, include: { person: true } });
    if (!before) throw notFound('Student');
    assertFresh(before.updatedAt, expectedUpdatedAt);
    if (before.status === 'ARCHIVED') throw conflict('STUDENT_ARCHIVED', 'Restore this student before editing the record.');
    let admissionKey: string | null | undefined;
    if ('admissionNumber' in changes) {
      if (!changes.admissionNumber && before.status !== 'DRAFT') throw invalid('admissionNumber', 'Only a draft can be without an admission number');
      admissionKey = await this.checkNumber(tx, schoolId, changes.admissionNumber, id);
    }
    const personChanges = pick(changes, PERSON_FIELDS);
    const studentChanges = pick(changes, STUDENT_FIELDS);
    const diff = {
      ...changesOf(before.person as unknown as Record<string, unknown>, personChanges),
      ...changesOf(before as unknown as Record<string, unknown>, studentChanges),
    };
    if (Object.keys(diff).length === 0) return;
    if (Object.keys(personChanges).length) await tx.person.update({ where: { id: before.personId }, data: dates(personChanges) as Prisma.PersonUncheckedUpdateInput });
    const data = dates(studentChanges) as Prisma.StudentUncheckedUpdateInput;
    if ('admissionNumber' in changes) data.admissionKey = admissionKey ?? null;
    await tx.student.update({ where: { id }, data: Object.keys(data).length ? data : { updatedAt: new Date() } });
    // A person's own details are touched too: the student's timestamp moves so stale forms are caught.
    const visible = Object.fromEntries(Object.entries(diff).filter(([field]) => !SENSITIVE_PERSON_FIELDS.has(field)));
    await this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, {
      action: 'updated', studentId: id, name: nameOf({ ...before.person, ...personChanges } as typeof before.person), fields: Object.keys(diff), changes: visible as Prisma.InputJsonObject,
    });
  }

  async update(schoolId: string, actorUserId: string, id: string, input: StudentUpdate) {
    try {
      await this.s.write(schoolId, (tx) => this.applyUpdate(tx, schoolId, actorUserId, id, input));
    } catch (error) {
      throw uniqueViolation(error, 'ADMISSION_NUMBER_TAKEN', 'That admission number is already used');
    }
    return this.get(schoolId, id);
  }

  /**
   * Moves a student between DRAFT, ACTIVE, INACTIVE, GRADUATED, WITHDRAWN,
   * TRANSFERRED and ARCHIVED. The student's status is not an enrolment's
   * status: leaving ends running enrolments only when asked to (and says so
   * in the record); archiving or deactivating refuses while any run.
   */
  async changeStatus(
    schoolId: string,
    actorUserId: string,
    id: string,
    input: { status: StudentStatus; reason?: string | null; endEnrollments: boolean; expectedUpdatedAt?: string },
  ) {
    await this.s.write(schoolId, async (tx) => {
      const before = await tx.student.findFirst({ where: { id, schoolId }, include: { person: true } });
      if (!before) throw notFound('Student');
      assertFresh(before.updatedAt, input.expectedUpdatedAt);
      if (before.status === input.status) throw conflict('STATUS_UNCHANGED', `This student is already ${input.status.toLowerCase()}`);
      const next = input.status;
      if (before.status === 'ARCHIVED' && next === 'ARCHIVED') throw conflict('STATUS_UNCHANGED', 'This student is already archived');
      if (next === 'DRAFT' && before.status !== 'DRAFT') throw conflict('STATUS_NOT_ALLOWED', 'A student cannot go back to being a draft');

      const running = await tx.enrollment.findMany({ where: { schoolId, studentId: id, status: 'ACTIVE' }, select: { id: true, unitId: true } });
      const leaver = (LEAVERS as readonly string[]).includes(next);
      if (running.length > 0 && next !== 'ACTIVE') {
        if (!leaver) throw conflict('STUDENT_HAS_ENROLLMENT', `${nameOf(before.person)} is enrolled. End the enrolment (withdraw, transfer or graduate) before making them ${next.toLowerCase()}.`, { running: running.length });
        if (!input.endEnrollments) {
          throw conflict('STUDENT_HAS_ENROLLMENT', `${nameOf(before.person)} has ${running.length} running enrolment(s). Confirm they should end with this change.`, { running: running.length });
        }
        const stamp = await schoolDate(tx, schoolId);
        for (const e of running) {
          const enrollment = await tx.enrollment.findUniqueOrThrow({ where: { id: e.id } });
          const endedOn = enrollment.enrolledOn > stamp ? enrollment.enrolledOn : stamp;
          await tx.enrollment.update({ where: { id: e.id }, data: { status: LEAVER_OUTCOME[next as (typeof LEAVERS)[number]], endedOn } });
          await tx.enrollmentTransition.create({
            data: {
              schoolId, studentId: id, kind: LEAVER_OUTCOME[next as (typeof LEAVERS)[number]], fromEnrollmentId: e.id, fromUnitId: e.unitId,
              note: input.reason ?? null, performedByUserId: actorUserId,
            },
          });
        }
        await this.s.record(tx, 'STUDENT_ENROLLMENT_CHANGED', schoolId, actorUserId, {
          action: 'ended_with_student_status', studentId: id, name: nameOf(before.person), count: running.length, status: next,
        });
      }

      const archiving = next === 'ARCHIVED';
      await tx.student.update({
        where: { id },
        data: {
          status: next,
          archivedAt: archiving ? new Date() : null,
          statusBeforeArchive: archiving ? before.status : null,
          ...(next === 'ACTIVE' && !before.registeredOn && { registeredOn: await schoolDate(tx, schoolId) }),
          // A record made before numbers were given automatically gets one now.
          ...(next === 'ACTIVE' && !before.admissionNumber && (await this.nextNumber(tx, schoolId, (before.registeredOn ?? await schoolDate(tx, schoolId)).getUTCFullYear()))),
        },
      });
      await this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, {
        action: archiving ? 'archived' : before.status === 'ARCHIVED' ? 'restored' : 'status_changed',
        studentId: id, name: nameOf(before.person), from: before.status, to: next, reason: input.reason ?? null,
      });
    });
    return this.get(schoolId, id);
  }

  /** Only a record with no history at all (no enrolment, guardian, document or movement) can be removed. Otherwise archive it. */
  async remove(schoolId: string, actorUserId: string, id: string) {
    let photo: string | null = null;
    await this.s.write(schoolId, async (tx) => {
      const student = await tx.student.findFirst({ where: { id, schoolId }, include: { person: true } });
      if (!student) throw notFound('Student');
      const [enrollments, guardians, documents, transitions] = await Promise.all([
        tx.enrollment.count({ where: { studentId: id } }),
        tx.studentGuardian.count({ where: { studentId: id } }),
        tx.studentDocument.count({ where: { studentId: id } }),
        tx.enrollmentTransition.count({ where: { studentId: id } }),
      ]);
      if (enrollments + guardians + documents + transitions > 0) {
        throw conflict('STUDENT_IN_USE', 'This student has enrolment, guardian or document history. Archive the record instead; the history is kept.');
      }
      photo = student.photoStorageKey;
      await tx.student.delete({ where: { id } });
      // The person goes too, unless they are also somebody's guardian.
      if ((await tx.studentGuardian.count({ where: { personId: student.personId } })) === 0) await tx.person.delete({ where: { id: student.personId } });
      await this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, { action: 'deleted', studentId: id, name: nameOf(student.person), admissionNumber: student.admissionNumber });
    });
    if (photo) await this.s.discard(photo);
    return { deleted: true };
  }

  // --- Photograph ---

  async setPhoto(schoolId: string, actorUserId: string, id: string, bytes: unknown, contentType: string | undefined) {
    if (!contentType || !PHOTO_TYPES.includes(contentType) || !Buffer.isBuffer(bytes)) throw new UnsupportedMediaTypeException('Upload a PNG or JPEG image');
    if (bytes.length === 0 || bytes.length > PHOTO_MAX_BYTES) throw new PayloadTooLargeException('The photograph must be an image of at most 1 MiB');
    if (!matchesSignature(contentType, bytes)) throw new UnsupportedMediaTypeException('The file is not a valid PNG or JPEG image');
    if (!(await this.s.prisma.student.findFirst({ where: { id, schoolId }, select: { id: true } }))) throw notFound('Student');

    const key = `schools/${schoolId}/students/${id}/photo/${randomUUID()}`;
    try {
      await this.s.storage.put(key, bytes, { contentType });
    } catch (error) {
      this.s.logger.error(`Could not store a photograph: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    let previous: string | null = null;
    try {
      await this.s.write(schoolId, async (tx) => {
        const student = await tx.student.findFirst({ where: { id, schoolId }, include: { person: true } });
        if (!student) throw notFound('Student');
        previous = student.photoStorageKey;
        await tx.student.update({
          where: { id },
          data: { photoStorageKey: key, photoContentType: contentType, photoSizeBytes: bytes.length, photoSha256: createHash('sha256').update(bytes).digest('hex'), photoUpdatedAt: new Date() },
        });
        await this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, { action: previous ? 'photo_replaced' : 'photo_added', studentId: id, name: nameOf(student.person) });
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
      const student = await tx.student.findFirst({ where: { id, schoolId }, include: { person: true } });
      if (!student) throw notFound('Student');
      if (!student.photoStorageKey) throw notFound('Photograph');
      previous = student.photoStorageKey;
      await tx.student.update({ where: { id }, data: { photoStorageKey: null, photoContentType: null, photoSizeBytes: null, photoSha256: null, photoUpdatedAt: null } });
      await this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, { action: 'photo_removed', studentId: id, name: nameOf(student.person) });
    });
    if (previous) await this.s.discard(previous);
    return this.get(schoolId, id);
  }

  async photo(schoolId: string, id: string) {
    const student = await this.s.prisma.student.findFirst({ where: { id, schoolId }, select: { photoStorageKey: true, photoContentType: true, photoSizeBytes: true, photoSha256: true } });
    if (!student?.photoStorageKey || !student.photoContentType) throw notFound('Photograph');
    let data: Buffer;
    try {
      data = await this.s.storage.get(student.photoStorageKey);
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) throw notFound('Photograph');
      this.s.logger.error(`Could not read a photograph: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    if (data.length !== student.photoSizeBytes || createHash('sha256').update(data).digest('hex') !== student.photoSha256) {
      throw conflict('PHOTO_CORRUPT', 'The photograph cannot be shown');
    }
    return { data, contentType: student.photoContentType, version: student.photoSha256!.slice(0, 16) };
  }
}
