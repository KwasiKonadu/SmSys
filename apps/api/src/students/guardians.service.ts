import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { assertFresh, changesOf, conflict, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import { type GuardianInput, PERSON_FIELDS, RESPONSIBILITY_FIELDS } from './student-schemas.js';
import { nameOf, SENSITIVE_PERSON_FIELDS, StudentSupport } from './student-support.js';
import { schoolDate } from '../school-config/business-date.js';

const RELATION_FIELDS = ['relationshipType', 'relationshipLabel', ...RESPONSIBILITY_FIELDS, 'extra', 'note'] as const;

const include = {
  person: true,
  student: { select: { id: true, admissionNumber: true, status: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } },
} satisfies Prisma.StudentGuardianInclude;
type Row = Prisma.StudentGuardianGetPayload<{ include: typeof include }>;

const presentPerson = (p: Row['person']) => ({
  id: p.id, name: nameOf(p), firstName: p.firstName, otherNames: p.otherNames, lastName: p.lastName, displayName: p.displayName,
  email: p.email, phone: p.phone, altPhone: p.altPhone, addressLine: p.addressLine, town: p.town, region: p.region,
  postalAddress: p.postalAddress, occupation: p.occupation, updatedAt: p.updatedAt,
});

const present = (r: Row) => ({
  id: r.id,
  studentId: r.studentId,
  student: { id: r.student.id, name: nameOf(r.student.person), admissionNumber: r.student.admissionNumber, status: r.student.status },
  person: presentPerson(r.person),
  relationshipType: r.relationshipType,
  relationshipLabel: r.relationshipLabel,
  isPrimaryContact: r.isPrimaryContact,
  isEmergencyContact: r.isEmergencyContact,
  hasFinancialResponsibility: r.hasFinancialResponsibility,
  canCollectStudent: r.canCollectStudent,
  hasEducationalResponsibility: r.hasEducationalResponsibility,
  extra: r.extra,
  startedOn: isoDate(r.startedOn),
  endedOn: r.endedOn ? isoDate(r.endedOn) : null,
  note: r.note,
  updatedAt: r.updatedAt,
});

const personData = (p: Record<string, unknown>) => {
  const out = { ...p };
  if (typeof out.dateOfBirth === 'string') out.dateOfBirth = toDate(out.dateOfBirth);
  return out;
};

/**
 * Guardians and other people connected to a student. A person is stored once
 * (`people`); each connection to a student is its own row with its own
 * responsibilities, started and ended on dates, never deleted. Siblings share
 * one guardian. No login is involved: a future portal can attach to the
 * relationship row without changing it.
 */
@Injectable()
export class GuardiansService {
  constructor(private readonly s: StudentSupport) {}

  async list(schoolId: string, studentId: string, includeEnded: boolean) {
    if (!(await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } }))) throw notFound('Student');
    const rows = await this.s.prisma.studentGuardian.findMany({
      where: { schoolId, studentId, ...(includeEnded ? {} : { endedOn: null }) },
      include,
      orderBy: [{ endedOn: { sort: 'asc', nulls: 'first' } }, { isPrimaryContact: 'desc' }, { startedOn: 'desc' }, { id: 'asc' }],
    });
    return rows.map(present);
  }

  /** People matching a search, to pick an existing guardian instead of entering one twice. */
  async searchPeople(schoolId: string, search: string) {
    const rows = await this.s.prisma.person.findMany({
      where: {
        schoolId,
        OR: [
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search } },
          { altPhone: { contains: search } },
        ],
      },
      include: { _count: { select: { guardianOf: { where: { endedOn: null } } } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      take: 20,
    });
    return rows.map((p) => ({ ...presentPerson({ ...p }), studentCount: p._count.guardianOf }));
  }

  /** One person and every student they are or were connected to. */
  async person(schoolId: string, personId: string) {
    const person = await this.s.prisma.person.findFirst({ where: { id: personId, schoolId } });
    if (!person) throw notFound('Person');
    const rows = await this.s.prisma.studentGuardian.findMany({ where: { schoolId, personId }, include, orderBy: [{ endedOn: { sort: 'asc', nulls: 'first' } }, { startedOn: 'desc' }] });
    return { ...presentPerson(person), relationships: rows.map(present) };
  }

  /** Takes the primary role away from whoever holds it, in the same transaction. */
  private async demotePrimary(tx: Prisma.TransactionClient, schoolId: string, studentId: string, exceptId: string | undefined, actorUserId: string) {
    const holders = await tx.studentGuardian.findMany({ where: { schoolId, studentId, endedOn: null, isPrimaryContact: true, ...(exceptId && { id: { not: exceptId } }) }, include: { person: true } });
    for (const holder of holders) {
      await tx.studentGuardian.update({ where: { id: holder.id }, data: { isPrimaryContact: false } });
      await this.s.record(tx, 'STUDENT_GUARDIAN_CHANGED', schoolId, actorUserId, {
        action: 'primary_contact_moved', studentId, relationId: holder.id, personId: holder.personId, name: nameOf(holder.person),
      });
    }
  }

  async insert(tx: Prisma.TransactionClient, schoolId: string, actorUserId: string, studentId: string, input: GuardianInput) {
    const student = await tx.student.findFirst({ where: { id: studentId, schoolId }, include: { person: true } });
    if (!student) throw notFound('Student');
    if (student.status === 'ARCHIVED') throw conflict('STUDENT_ARCHIVED', 'Restore this student before changing their guardians.');
    let personId = input.personId;
    let person;
    if (personId) {
      person = await tx.person.findFirst({ where: { id: personId, schoolId } });
      if (!person) throw invalid('personId', 'Choose a person of this school');
      if (personId === student.personId) throw invalid('personId', 'A student cannot be their own guardian');
      const open = await tx.studentGuardian.findFirst({ where: { schoolId, studentId, personId, endedOn: null } });
      if (open) throw conflict('GUARDIAN_EXISTS', `${nameOf(person)} is already linked to this student. Change that relationship instead.`);
    } else {
      person = await tx.person.create({ data: { ...(personData(input.person!) as object), schoolId, createdByUserId: actorUserId } as Prisma.PersonUncheckedCreateInput });
      personId = person.id;
    }
    // The database allows one primary contact at a time, so the role moves first.
    if (input.isPrimaryContact) await this.demotePrimary(tx, schoolId, studentId, undefined, actorUserId);
    const row = await tx.studentGuardian.create({
      data: {
        schoolId, studentId, personId, relationshipType: input.relationshipType, relationshipLabel: input.relationshipLabel ?? null,
        isPrimaryContact: input.isPrimaryContact ?? false, isEmergencyContact: input.isEmergencyContact ?? false,
        hasFinancialResponsibility: input.hasFinancialResponsibility ?? false, canCollectStudent: input.canCollectStudent ?? false,
        hasEducationalResponsibility: input.hasEducationalResponsibility ?? false, extra: input.extra ?? {},
        startedOn: input.startedOn ? toDate(input.startedOn) : await schoolDate(tx, schoolId), note: input.note ?? null, createdByUserId: actorUserId,
      },
    });
    await this.s.record(tx, 'STUDENT_GUARDIAN_CHANGED', schoolId, actorUserId, {
      action: 'added', studentId, studentName: nameOf(student.person), relationId: row.id, personId, name: nameOf(person),
      newPerson: !input.personId, relationshipType: row.relationshipType,
      responsibilities: RESPONSIBILITY_FIELDS.filter((f) => row[f]),
    });
    return row.id;
  }

  async add(schoolId: string, actorUserId: string, studentId: string, input: GuardianInput) {
    const id = await this.s
      .write(schoolId, (tx) => this.insert(tx, schoolId, actorUserId, studentId, input))
      .catch((error) => {
        throw uniqueViolation(error, 'GUARDIAN_EXISTS', 'That person is already linked to this student');
      });
    return this.one(schoolId, id);
  }

  private async one(schoolId: string, id: string) {
    const row = await this.s.prisma.studentGuardian.findFirst({ where: { id, schoolId }, include });
    if (!row) throw notFound('Guardian relationship');
    return present(row);
  }

  async applyUpdate(
    tx: Prisma.TransactionClient,
    schoolId: string,
    actorUserId: string,
    studentId: string,
    relationId: string,
    input: Record<string, unknown> & { person?: Record<string, unknown>; expectedUpdatedAt?: string },
  ) {
    const { expectedUpdatedAt, person: personChanges = {}, ...changes } = input;
  const before = await tx.studentGuardian.findFirst({ where: { id: relationId, schoolId, studentId }, include: { person: true } });
  if (!before) throw notFound('Guardian relationship');
  assertFresh(before.updatedAt, expectedUpdatedAt);
  if (before.endedOn) throw conflict('RELATIONSHIP_ENDED', 'This relationship has ended. Add a new one instead.');
  const diff = changesOf(before as unknown as Record<string, unknown>, Object.fromEntries(RELATION_FIELDS.filter((f) => f in changes).map((f) => [f, changes[f]])));
  const personDiff = changesOf(before.person as unknown as Record<string, unknown>, Object.fromEntries(PERSON_FIELDS.filter((f) => f in personChanges).map((f) => [f, personChanges[f]])));
  if (!Object.keys(diff).length && !Object.keys(personDiff).length) return;
  if (changes.isPrimaryContact === true) await this.demotePrimary(tx, schoolId, studentId, relationId, actorUserId);
  await tx.studentGuardian.update({ where: { id: relationId }, data: Object.fromEntries(RELATION_FIELDS.filter((f) => f in changes).map((f) => [f, changes[f]])) as Prisma.StudentGuardianUncheckedUpdateInput });
  if (Object.keys(personDiff).length) {
    await tx.person.update({ where: { id: before.personId }, data: personData(Object.fromEntries(Object.keys(personDiff).map((f) => [f, personChanges[f]]))) as Prisma.PersonUncheckedUpdateInput });
  }
  const visible = Object.fromEntries(Object.entries(diff).filter(([f]) => !SENSITIVE_PERSON_FIELDS.has(f)));
  await this.s.record(tx, 'STUDENT_GUARDIAN_CHANGED', schoolId, actorUserId, {
    action: 'updated', studentId, relationId, personId: before.personId, name: nameOf(before.person),
    fields: Object.keys(diff), changes: visible as Prisma.InputJsonObject, personFields: Object.keys(personDiff),
  });
  }

  async update(
    schoolId: string,
    actorUserId: string,
    studentId: string,
    relationId: string,
    input: Record<string, unknown> & { person?: Record<string, unknown>; expectedUpdatedAt?: string },
  ) {
    await this.s.write(schoolId, (tx) => this.applyUpdate(tx, schoolId, actorUserId, studentId, relationId, input));
    return this.one(schoolId, relationId);
  }

  /** Ends the relationship; the person and the record of it stay. */
  async end(schoolId: string, actorUserId: string, studentId: string, relationId: string, input: { endedOn?: string; expectedUpdatedAt?: string }) {
    await this.s.write(schoolId, async (tx) => {
      const row = await tx.studentGuardian.findFirst({ where: { id: relationId, schoolId, studentId }, include: { person: true } });
      if (!row) throw notFound('Guardian relationship');
      assertFresh(row.updatedAt, input.expectedUpdatedAt);
      if (row.endedOn) throw conflict('RELATIONSHIP_ENDED', 'This relationship has already ended');
      const endedOn = input.endedOn ? toDate(input.endedOn) : await schoolDate(tx, schoolId);
      if (endedOn < row.startedOn) throw invalid('endedOn', 'The end date cannot be before the start date');
      await tx.studentGuardian.update({ where: { id: relationId }, data: { endedOn, isPrimaryContact: false } });
      await this.s.record(tx, 'STUDENT_GUARDIAN_CHANGED', schoolId, actorUserId, {
        action: 'ended', studentId, relationId, personId: row.personId, name: nameOf(row.person), endedOn: isoDate(endedOn), wasPrimary: row.isPrimaryContact,
      });
    });
    return this.one(schoolId, relationId);
  }
}
