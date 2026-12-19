import { Injectable } from '@nestjs/common';
import { identifierKeyOf, nameKeyOf } from '../../../registrations/registration-catalogue.js';
import { staffSchema, staffUpdateSchema } from '../../../staff/staff-schemas.js';
import { StaffService } from '../../../staff/staff.service.js';
import { GuardiansService } from '../../../students/guardians.service.js';
import { guardianSchema, PERSON_FIELDS, studentSchema, studentUpdateSchema } from '../../../students/student-schemas.js';
import { nameOf } from '../../../students/student-support.js';
import { StudentsService } from '../../../students/students.service.js';
import { StudentPermissions as S } from '../../../access/permissions/student.permissions.js';
import { StaffPermissions as F } from '../../../access/permissions/staff.permissions.js';
import { check, conflict, invalid, skip, type Adapter, type Context, type Plan } from '../adapter.js';
import type { Field, Values } from '../fields.js';

const GENDERS = ['FEMALE', 'MALE', 'OTHER'] as const;
const gender: Field = { key: 'gender', label: 'Gender', type: 'enum', values: GENDERS, synonyms: { f: 'FEMALE', m: 'MALE' }, mappable: true, aliases: ['Sex'] };
const firstName: Field = { key: 'firstName', label: 'First name', type: 'text', required: true, aliases: ['Given name', 'Forename'] };
const lastName: Field = { key: 'lastName', label: 'Last name', type: 'text', required: true, aliases: ['Surname', 'Family name'] };
const otherNames: Field = { key: 'otherNames', label: 'Other names', type: 'text', aliases: ['Middle name', 'Middle names'] };
const dateOfBirth: Field = { key: 'dateOfBirth', label: 'Date of birth', type: 'date', aliases: ['DOB', 'Birth date'] };
const contact: Field[] = [
  { key: 'email', label: 'Email', type: 'text', aliases: ['Email address', 'E-mail'] },
  { key: 'phone', label: 'Phone', type: 'text', aliases: ['Phone number', 'Telephone', 'Mobile', 'Contact'] },
  { key: 'addressLine', label: 'Address', type: 'text', aliases: ['Residential address'] },
  { key: 'town', label: 'Town', type: 'text', aliases: ['City'] },
  { key: 'region', label: 'Region', type: 'text' },
  { key: 'nationality', label: 'Nationality', type: 'text' },
];
const admission: Field = { key: 'admissionNumber', label: 'Admission number', type: 'text', aliases: ['Admission no', 'Admission no.', 'Adm No', 'Student number', 'Student ID'] };

const STUDENT_FIELDS: Field[] = [
  admission, firstName, otherNames, lastName,
  { key: 'displayName', label: 'Preferred name', type: 'text' },
  gender, dateOfBirth, ...contact,
  { key: 'status', label: 'Status', type: 'enum', values: ['DRAFT', 'ACTIVE', 'INACTIVE', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED'], mappable: true },
  { key: 'registeredOn', label: 'Registered on', type: 'date', aliases: ['Admission date', 'Date admitted', 'Registered'] },
  { key: 'previousSchool', label: 'Previous school', type: 'text', aliases: ['Former school'] },
  { key: 'previousSchoolNotes', label: 'Previous school notes', type: 'text' },
];

const present = (values: Values, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => values[k] !== undefined).map((k) => [k, values[k]]));
const isoOf = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
/** A normalized value as text; adapters' text fields are already strings. */
const textOf = (v: unknown) => (v as string | undefined) ?? '';

/** The supplied fields whose values differ from what is stored. */
function differences(stored: object, given: Record<string, unknown>) {
  const have = stored as Record<string, unknown>;
  return Object.keys(given).filter((k) => k !== 'extra' && textOf(isoOf(have[k])?.toString()) !== textOf(given[k]?.toString()));
}

@Injectable()
export class PeopleAdapters {
  constructor(
    private readonly students: StudentsService,
    private readonly guardians: GuardiansService,
    private readonly staff: StaffService,
  ) {}

  list(): Adapter[] {
    return [
      { type: 'STUDENTS', label: 'Students', schemaVersion: 1, fields: STUDENT_FIELDS, extra: true, modes: ['CREATE_ONLY', 'SAFE_UPDATE'], permissions: [S.STUDENTS_MANAGE], plan: (c, v) => this.student(c, v) },
      { type: 'GUARDIANS', label: 'Guardians and relationships', schemaVersion: 1, fields: GUARDIAN_FIELDS, modes: ['CREATE_ONLY', 'SAFE_UPDATE'], permissions: [S.GUARDIANS_MANAGE], plan: (c, v) => this.guardian(c, v) },
      { type: 'STAFF', label: 'Staff', schemaVersion: 1, fields: STAFF_FIELDS, extra: true, modes: ['CREATE_ONLY', 'SAFE_UPDATE'], permissions: [F.STAFF_MANAGE], plan: (c, v) => this.staffMember(c, v) },
    ];
  }

  private async student(c: Context, values: Values): Promise<Plan> {
    const { status, ...rest } = values as Values & { status?: string };
    const schoolId = c.school.schoolId;
    const number = rest.admissionNumber as string | undefined;
    // Statuses other than draft and active are history: set after the record is made, by no other route.
    const creating = check(studentSchema, { ...rest, ...(status === 'DRAFT' || status === 'ACTIVE' ? { status } : {}) }, STUDENT_FIELDS);
    if ('plan' in creating) return creating.plan;
    const final = status ?? (number ? 'ACTIVE' : 'DRAFT');
    if (final !== 'DRAFT' && !number) return invalid('Admission number is required unless the status is draft');
    const key = number
      ? `number:${identifierKeyOf(number)}`
      : `name:${nameKeyOf(`${textOf(values.firstName)}${textOf(values.lastName)}`)}:${textOf(values.dateOfBirth)}`;

    const existing = number
      ? await c.tx.student.findFirst({ where: { schoolId, admissionKey: identifierKeyOf(number) }, include: { person: true } })
      : null;
    if (existing) {
      if (nameKeyOf(`${existing.person.firstName}${existing.person.lastName}`) !== nameKeyOf(`${textOf(values.firstName)}${textOf(values.lastName)}`)) {
        return conflict(`Admission number ${number} belongs to ${nameOf(existing.person)}, a different name`, key);
      }
      const given = present(rest, [...PERSON_FIELDS, 'registeredOn', 'previousSchool', 'previousSchoolNotes']);
      const extra = rest.extra && Object.entries(rest.extra).some(([k, v]) => (existing.extra as Record<string, string>)[k] !== v) ? rest.extra : undefined;
      const changed = [...differences({ ...existing.person, registeredOn: existing.registeredOn, previousSchool: existing.previousSchool, previousSchoolNotes: existing.previousSchoolNotes }, given), ...(extra ? ['extra fields'] : [])];
      if (changed.length === 0) return skip(key, `${nameOf(existing.person)} is already recorded`);
      if (c.mode !== 'SAFE_UPDATE') return conflict(`${nameOf(existing.person)} is already recorded with a different ${changed.join(', ')}`, key);
      if (existing.status === 'ARCHIVED') return conflict(`${nameOf(existing.person)} is archived and cannot be updated`, key);
      const update = check(studentUpdateSchema, { ...given, ...(extra && { extra: { ...(existing.extra as Record<string, string>), ...extra } }) }, STUDENT_FIELDS);
      if ('plan' in update) return update.plan;
      return { outcome: 'UPDATE', keys: [key], note: `Updates ${changed.join(', ')}`, apply: async () => (await this.students.applyUpdate(c.tx, schoolId, c.school.userId, existing.id, update.data), existing.id) };
    }

    const dob = values.dateOfBirth as string | undefined;
    const twins = `student-name:${nameKeyOf(`${textOf(values.firstName)}${textOf(values.lastName)}`)}`;
    if (c.decision?.action !== 'CREATE') {
      const twin = namedEarlier(c, twins).find((t) => !dob || !t.detail || t.detail === dob);
      if (twin) return twinReview(twin.line, key, 'student');
      const similar = await c.tx.student.findMany({
        where: {
          schoolId,
          person: {
            firstName: { equals: String(values.firstName), mode: 'insensitive' },
            lastName: { equals: String(values.lastName), mode: 'insensitive' },
            ...(values.dateOfBirth ? { OR: [{ dateOfBirth: new Date(`${values.dateOfBirth as string}T00:00:00Z`) }, { dateOfBirth: null }] } : {}),
          },
        },
        include: { person: true },
        take: 5,
      });
      if (similar.length) {
        return {
          outcome: 'REVIEW', keys: [key], message: 'A student with this name is already recorded. Skip this row, or confirm it is a different person.',
          candidates: similar.map((s) => ({ id: s.id, label: `${nameOf(s.person)} (${s.admissionNumber ?? 'no number'})` })),
        };
      }
    }
    remember(c, twins, dob);
    return {
      outcome: 'CREATE', keys: [key],
      ...(final === 'DRAFT' && !number && { note: 'No admission number: added as a draft' }),
      apply: async () => {
        const id = await this.students.insert(c.tx, schoolId, c.school.userId, creating.data);
        if (final !== 'DRAFT' && final !== 'ACTIVE') {
          await c.tx.student.update({ where: { id }, data: { status: final as 'INACTIVE' } });
          await c.tx.auditEvent.create({ data: { type: 'STUDENT_CHANGED', schoolId, actorUserId: c.school.userId, metadata: { action: 'status_changed', studentId: id, to: final, via: 'import' } } });
        }
        return id;
      },
    };
  }

  private async guardian(c: Context, values: Values): Promise<Plan> {
    const schoolId = c.school.schoolId;
    const { studentAdmissionNumber, endedOn, relationshipType, relationshipLabel, startedOn, ...rest } = values as Record<string, any>;
    const flags = present(rest, FLAGS);
    const details = present(rest, PERSON_FIELDS);
    const student = await c.tx.student.findFirst({ where: { schoolId, admissionKey: identifierKeyOf(String(studentAdmissionNumber)) }, include: { person: true } });
    if (!student) return invalid(`No student has the admission number ${studentAdmissionNumber}`);
    const input = check(guardianSchema, { person: details, relationshipType: relationshipType ?? 'GUARDIAN', ...flags, ...(relationshipLabel && { relationshipLabel }), ...(startedOn && { startedOn }) }, GUARDIAN_FIELDS);
    if ('plan' in input) return input.plan;
    if (endedOn && startedOn && endedOn < startedOn) return invalid('The end date is before the start date');

    const full = nameKeyOf(`${textOf(details.firstName)}${textOf(details.lastName)}`);
    const phones = [details.phone, details.altPhone].filter(Boolean) as string[];
    const contactKey = textOf(details.email ?? details.phone).toLowerCase().replace(/\s/g, '');
    const key = `${student.id}:${full}:${contactKey}`;

    // A person is matched on a contact detail AND the name. Either alone is only a hint for a human.
    const near = await c.tx.person.findMany({
      where: {
        schoolId,
        OR: [
          ...(details.email ? [{ email: { equals: textOf(details.email), mode: 'insensitive' as const } }] : []),
          ...(phones.length ? [{ phone: { in: phones } }, { altPhone: { in: phones } }] : []),
          { firstName: { equals: String(details.firstName), mode: 'insensitive' }, lastName: { equals: String(details.lastName), mode: 'insensitive' } },
        ],
      },
      include: { student: { select: { id: true } } },
      take: 20,
    });
    const sameContact = (p: { email: string | null; phone: string | null; altPhone: string | null }) =>
      (details.email && p.email?.toLowerCase() === textOf(details.email).toLowerCase()) || phones.some((n) => n === p.phone || n === p.altPhone);
    const nameMatches = (p: { firstName: string; lastName: string }) => nameKeyOf(`${p.firstName}${p.lastName}`) === full;
    let matches = near.filter((p) => sameContact(p) && nameMatches(p));
    const decision = c.decision;
    if (decision?.action === 'USE') {
      matches = near.filter((p) => p.id === decision.id);
      if (!matches.length) return invalid('The chosen person is no longer one of the possible matches');
    }
    const personKey = `person:${full}:${contactKey}`;
    if (matches.length > 1 || (!matches.length && near.length && decision?.action !== 'CREATE')) {
      return {
        outcome: 'REVIEW', keys: [key],
        message: matches.length > 1 ? 'Several recorded people match. Choose which one this is.' : 'Someone with this name or contact is already recorded. Choose that person, or create a new one.',
        candidates: (matches.length ? matches : near).slice(0, 5).map((p) => ({ id: p.id, label: `${nameOf(p)}${p.phone ? `, ${p.phone}` : ''}${p.email ? `, ${p.email}` : ''}` })),
      };
    }
    const person = matches[0];
    if (person?.id === student.personId) return invalid('A student cannot be their own guardian');

    if (person) {
      const open = await c.tx.studentGuardian.findFirst({ where: { schoolId, studentId: student.id, personId: person.id, endedOn: null } });
      const past = endedOn && (await c.tx.studentGuardian.findFirst({ where: { schoolId, studentId: student.id, personId: person.id, endedOn: new Date(`${endedOn}T00:00:00Z`) } }));
      if (past) return skip(key, 'This past relationship is already recorded');
      if (open) {
        const changes = { ...flags, ...(relationshipType && { relationshipType }), ...(relationshipLabel && { relationshipLabel }) };
        const changed = differences(open, changes);
        if (endedOn) return conflict('A current relationship exists; end it on the student page rather than by import', key);
        if (!changed.length) return skip(key, `${nameOf(person)} is already linked to this student`);
        if (c.mode !== 'SAFE_UPDATE') return conflict(`${nameOf(person)} is already linked with a different ${changed.join(', ')}`, key);
        return { outcome: 'UPDATE', keys: [key], note: `Updates ${changed.join(', ')}`, apply: async () => (await this.guardians.applyUpdate(c.tx, schoolId, c.school.userId, student.id, open.id, changes), open.id) };
      }
    }
    const made = c.pending.get(personKey);
    // Someone an earlier line creates is as much a possible match as someone already recorded: processing will find them.
    if (!person && made === undefined) {
      const hints = [`guardian-name:${full}`, ...[details.email && textOf(details.email).toLowerCase(), ...phones].filter(Boolean).map((v) => `guardian-contact:${v as string}`)];
      if (decision?.action !== 'CREATE') {
        const twin = hints.flatMap((h) => namedEarlier(c, h))[0];
        if (twin) return twinReview(twin.line, key, 'person');
      }
      for (const hint of hints) remember(c, hint);
    }
    if (c.preview && !person) c.pending.set(personKey, c.line);
    return {
      outcome: 'CREATE', keys: [key],
      note: person ? `Links the recorded person ${nameOf(person)}` : made ? `Links the person created from line ${made as number}` : 'Creates the person',
      apply: async () => {
        const { person: _new, ...relation } = input.data;
        const id = await this.guardians.insert(c.tx, schoolId, c.school.userId, student.id, {
          ...relation,
          ...(person ? { personId: person.id } : { person: input.data.person }),
          // A relationship that had already ended never holds the primary role.
          ...(endedOn && { isPrimaryContact: false }),
        });
        if (endedOn) await c.tx.studentGuardian.update({ where: { id }, data: { endedOn: new Date(`${endedOn}T00:00:00Z`) } });
        return id;
      },
    };
  }

  private async staffMember(c: Context, values: Values): Promise<Plan> {
    const schoolId = c.school.schoolId;
    const { designation, departments, status, dateLeft, staffType, ...rest } = values as Record<string, any>;
    let designationId: string | undefined;
    if (designation) {
      const found = await c.tx.staffDesignation.findFirst({ where: { schoolId, nameKey: nameKeyOf(designation), status: 'ACTIVE' } });
      if (!found) return invalid(`There is no designation called "${designation}". Create it first.`);
      designationId = found.id;
    }
    const departmentIds: string[] = [];
    for (const name of (departments as string[] | undefined) ?? []) {
      const found = await c.tx.staffDepartment.findFirst({ where: { schoolId, nameKey: nameKeyOf(name), status: 'ACTIVE' } });
      if (!found) return invalid(`There is no department called "${name}". Create it first.`);
      departmentIds.push(found.id);
    }
    const given = { ...rest, ...(designationId && { designationId }), ...(staffType && { staffType }) };
    const creating = check(staffSchema, { ...given, ...(departmentIds.length && { departmentIds }) }, STAFF_FIELDS);
    if ('plan' in creating) return creating.plan;
    if (status === 'LEFT' && !dateLeft) return invalid('Give the date left for someone who has left');
    if (dateLeft && status !== 'LEFT') return invalid('A date left goes with the status left');
    if (dateLeft && rest.dateJoined && dateLeft < rest.dateJoined) return invalid('The date left is before the date joined');

    const full = nameKeyOf(`${rest.firstName}${rest.lastName}`);
    const key = rest.staffNumber ? `number:${identifierKeyOf(rest.staffNumber)}` : `name:${full}:${rest.email ?? rest.phone ?? rest.dateOfBirth ?? ''}`;
    const existing = rest.staffNumber ? await c.tx.staff.findFirst({ where: { schoolId, staffNumberKey: identifierKeyOf(rest.staffNumber) } }) : null;
    if (existing) {
      const name = `${existing.firstName} ${existing.lastName}`;
      if (nameKeyOf(`${existing.firstName}${existing.lastName}`) !== full) return conflict(`Staff number ${rest.staffNumber} belongs to ${name}, a different name`, key);
      const { staffNumber: _number, ...profile } = given;
      const changed = differences(existing, profile);
      if (!changed.length) return skip(key, `${name} is already recorded`);
      if (c.mode !== 'SAFE_UPDATE') return conflict(`${name} is already recorded with a different ${changed.join(', ')}`, key);
      if (existing.status === 'ARCHIVED') return conflict(`${name} is archived and cannot be updated`, key);
      const update = check(staffUpdateSchema, profile, STAFF_FIELDS);
      if ('plan' in update) return update.plan;
      return { outcome: 'UPDATE', keys: [key], note: `Updates ${changed.join(', ')}`, apply: async () => (await this.staff.applyUpdate(c.tx, schoolId, c.school.userId, existing.id, update.data), existing.id) };
    }
    const twins = `staff-name:${full}`;
    if (c.decision?.action !== 'CREATE') {
      const [twin] = namedEarlier(c, twins);
      if (twin) return twinReview(twin.line, key, 'staff member');
      const similar = await c.tx.staff.findMany({ where: { schoolId, firstName: { equals: rest.firstName, mode: 'insensitive' }, lastName: { equals: rest.lastName, mode: 'insensitive' } }, take: 5 });
      if (similar.length) {
        return {
          outcome: 'REVIEW', keys: [key], message: 'A staff member with this name is already recorded. Skip this row, or confirm it is a different person.',
          candidates: similar.map((s) => ({ id: s.id, label: `${s.firstName} ${s.lastName} (${s.staffNumber ?? 'no number'})` })),
        };
      }
    }
    remember(c, twins);
    return {
      outcome: 'CREATE', keys: [key],
      apply: async () => {
        const staff = await this.staff.insert(c.tx, schoolId, c.school.userId, creating.data);
        if (status && status !== 'ACTIVE') {
          await c.tx.staff.update({ where: { id: staff.id }, data: { status, ...(dateLeft && { dateLeft: new Date(`${dateLeft}T00:00:00Z`) }) } });
          await c.tx.auditEvent.create({ data: { type: 'STAFF_CHANGED', schoolId, actorUserId: c.school.userId, metadata: { action: 'status_changed', staffId: staff.id, to: status, via: 'import' } } });
        }
        return staff.id;
      },
    };
  }
}

/** Rows of this file, during the preview, that will already have created someone under this hint. */
const namedEarlier = (c: Context, hint: string) => (c.pending.get(hint) as { line: number; detail?: string }[] | undefined) ?? [];
const remember = (c: Context, hint: string, detail?: string) => {
  if (c.preview) c.pending.set(hint, [...namedEarlier(c, hint), { line: c.line, detail }]);
};
const twinReview = (line: number, key: string, what: string): Plan => ({
  outcome: 'REVIEW', keys: [key], candidates: [],
  message: `Line ${line} creates a ${what} who may be the same. Skip this row, confirm it is a different person, or correct it to match.`,
});

const FLAGS = ['isPrimaryContact', 'isEmergencyContact', 'hasFinancialResponsibility', 'canCollectStudent', 'hasEducationalResponsibility'];
const flag = (key: string, label: string, ...aliases: string[]): Field => ({ key, label, type: 'boolean', aliases });

const GUARDIAN_FIELDS: Field[] = [
  { ...admission, key: 'studentAdmissionNumber', label: 'Student admission number', required: true, aliases: admission.aliases!.concat('Admission number') },
  firstName, otherNames, lastName, gender, ...contact,
  { key: 'altPhone', label: 'Other phone', type: 'text', aliases: ['Alternative phone'] },
  { key: 'occupation', label: 'Occupation', type: 'text' },
  { key: 'relationshipType', label: 'Relationship', type: 'enum', values: ['PARENT', 'GUARDIAN', 'OTHER'], mappable: true, aliases: ['Relationship type'] },
  { key: 'relationshipLabel', label: 'Relationship description', type: 'text' },
  flag('isPrimaryContact', 'Primary contact'),
  flag('isEmergencyContact', 'Emergency contact'),
  flag('hasFinancialResponsibility', 'Financial responsibility', 'Pays fees'),
  flag('canCollectStudent', 'Can collect student', 'Pickup allowed'),
  flag('hasEducationalResponsibility', 'Educational responsibility'),
  { key: 'startedOn', label: 'Relationship start date', type: 'date' },
  { key: 'endedOn', label: 'Relationship end date', type: 'date' },
];

const STAFF_FIELDS: Field[] = [
  { key: 'staffNumber', label: 'Staff number', type: 'text', aliases: ['Staff no', 'Staff ID', 'Employee number'] },
  firstName, otherNames, lastName, gender, dateOfBirth, ...contact,
  { key: 'emergencyContactName', label: 'Emergency contact name', type: 'text' },
  { key: 'emergencyContactPhone', label: 'Emergency contact phone', type: 'text' },
  { key: 'staffType', label: 'Staff type', type: 'enum', values: ['TEACHING', 'NON_TEACHING'], mappable: true, aliases: ['Category'] },
  { key: 'designation', label: 'Designation', type: 'text', aliases: ['Job title', 'Position'] },
  { key: 'departments', label: 'Departments', type: 'list', aliases: ['Department'] },
  { key: 'dateJoined', label: 'Date joined', type: 'date', aliases: ['Hire date'] },
  { key: 'status', label: 'Status', type: 'enum', values: ['ACTIVE', 'INACTIVE', 'LEFT'], mappable: true },
  { key: 'dateLeft', label: 'Date left', type: 'date' },
];
