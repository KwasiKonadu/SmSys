import { VERIFIED_ACCESS } from '../access/verified-access.js';
import { Injectable } from '@nestjs/common';
import { permissionCatalog } from '../access/permission-catalog.js';
import { AttendancePermissions, ExamPermissions } from '../access/permissions/index.js';
import { AttendanceSupport } from '../attendance/attendance-support.js';
import { ExamSupport } from '../exams/exam-support.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { RecipientType } from '../generated/prisma/enums.js';
import { nameOf } from '../students/student-support.js';
import { CHANNELS, type Channel, type EventDefinition } from './catalogue.js';
import { schoolDate } from '../school-config/business-date.js';

type Client = Prisma.TransactionClient;
export interface Audience { type: string; filter?: 'ALL' | 'PRIMARY' | 'FINANCIAL' | 'EDUCATIONAL'; roleId?: string; groupId?: string; userIds?: string[] }
export interface Payload { studentId?: string; unitId?: string; userId?: string; refs?: Record<string, string>; vars: Record<string, string> }
export interface Recipient { type: RecipientType; refId: string; userId: string | null; name: string; hasEmail: boolean; hasPhone: boolean }
export interface Plan { channels: Channel[]; audiences: Audience[]; batchMinutes: number | null }

const ADMIN_ROLE = 'school_admin';

/**
 * Who may be told about an event, as of now. Used when notifications are created, again immediately before anything
 * is sent, and when an in-app notification is shown, so that a later loss of access is honoured.
 */
@Injectable()
export class EligibilityService {
  constructor(
    private readonly attendance: AttendanceSupport,
    private readonly exams: ExamSupport,
  ) {}

  /** The school's current rule for an event, or null when nothing is to be sent. Mandatory notices have a fixed one. */
  async plan(client: Client, schoolId: string, eventType: string, definition: EventDefinition): Promise<Plan | null> {
    if (definition.mandatory) {
      const type = definition.mandatory.audience === 'ADMINISTRATORS' ? 'ADMINISTRATORS' : 'SUBJECT_USER';
      return { channels: CHANNELS.filter((c) => definition.mandatory!.channels.includes(c)), audiences: [{ type }], batchMinutes: null };
    }
    const rule = await client.notificationRule.findUnique({ where: { schoolId_eventType: { schoolId, eventType } } });
    if (!rule?.enabled) return null;
    const audiences = (rule.audiences as unknown as Audience[]).filter((a) => (definition.audiences as readonly string[]).includes(a.type));
    const channels = CHANNELS.filter((c) => rule.channels.includes(c));
    return channels.length ? { channels, audiences, batchMinutes: rule.batchMinutes } : null;
  }

  /**
   * Why nothing about this event may be sent any more: the school is suspended (only mandatory notices pass), or the
   * fact it announced no longer holds.
   */
  async withdrawn(client: Client, schoolId: string, eventType: string, definition: EventDefinition, payload: Payload) {
    const school = await client.school.findUniqueOrThrow({ where: { id: schoolId }, select: { status: true } });
    if (school.status === 'SUSPENDED' && !definition.mandatory) return 'SCHOOL_SUSPENDED';
    const refs = payload.refs ?? {};
    let holds = true;
    if (eventType === 'attendance.absent' && refs.registerId && payload.studentId) {
      holds = (await client.attendanceEntry.count({ where: { schoolId, registerId: refs.registerId, studentId: payload.studentId, countsAs: 'ABSENT' } })) > 0;
    } else if (eventType === 'fee.assigned' && refs.assignmentId) {
      holds = (await client.feeAssignment.count({ where: { schoolId, id: refs.assignmentId, supersededAt: null } })) > 0;
    } else if (eventType === 'fee.payment_received' && refs.paymentId) {
      holds = (await client.feePayment.count({ where: { schoolId, id: refs.paymentId, reversal: null } })) > 0;
    } else if (eventType === 'exam.results_approved' && refs.examinationId) {
      holds = (await client.examResult.count({ where: { schoolId, examinationId: refs.examinationId, subjectId: refs.subjectId, unitId: payload.unitId, status: { in: ['APPROVED', 'FINALIZED'] } } })) > 0;
    } else if (eventType === 'school.status_changed') {
      holds = school.status.toLowerCase().replaceAll('_', ' ') === payload.vars.school_status;
    }
    return holds ? null : 'SUPERSEDED';
  }

  /**
   * Whether a member may see the records an event came from: active, holding the module's read permission and, for
   * attendance and examinations, within the classes and subjects they may work with.
   */
  async memberMayRead(client: Client, schoolId: string, userId: string, definition: EventDefinition, payload: Payload) {
    const membership = await client.schoolMembership.findFirst({ where: { schoolId, userId, status: 'ACTIVE', user: { status: 'ACTIVE' }, ...VERIFIED_ACCESS }, select: { id: true } });
    if (!membership) return false;
    if (!definition.permission) return true;
    const rows = await client.schoolRolePermission.findMany({ where: { schoolId, schoolRole: { assignments: { some: { membershipId: membership.id } } } }, select: { permission: true } });
    const permissions = permissionCatalog.inScope(rows.map((r) => r.permission), 'SCHOOL') as Set<string>;
    if (!permissions.has(definition.permission)) return false;
    const scope = { userId, permissions, all: false };
    const refs = payload.refs ?? {};

    if (definition.category === 'attendance') {
      if (permissions.has(AttendancePermissions.SCOPE_ALL)) return true;
      if (!payload.unitId) return false;
      const register = refs.registerId ? await client.attendanceRegister.findFirst({ where: { schoolId, id: refs.registerId } }) : null;
      if (register) return this.attendance.canWorkWith(client, schoolId, scope, payload.unitId, register.academicYearId, register.date);
      return (await this.attendance.teachingScope(client, schoolId, userId)).some((a) => a.unitId === payload.unitId);
    }
    if (definition.category === 'examinations') {
      if (permissions.has(ExamPermissions.SCOPE_ALL)) return true;
      if (!payload.unitId || !refs.examinationId || !refs.subjectId) return false;
      const exam = await client.examination.findFirst({ where: { schoolId, id: refs.examinationId } });
      return !!exam && this.exams.canWork(client, schoolId, scope, exam as never, payload.unitId, refs.subjectId);
    }
    return true;
  }

  /** The people an event's audiences name now. `only` limits the work to one recipient. */
  async recipients(client: Client, schoolId: string, definition: EventDefinition, payload: Payload, audiences: Audience[], only?: string) {
    const found = new Map<string, Recipient>();
    const add = (r: Recipient) => { if ((!only || r.refId === only) && !found.has(`${r.type}:${r.refId}`)) found.set(`${r.type}:${r.refId}`, r); };
    const members = new Set<string>();
    const administrators = new Set<string>();

    for (const audience of audiences) {
      if (audience.type === 'SUBJECT_USER' && payload.userId) {
        const user = await client.user.findFirst({ where: { id: payload.userId, status: 'ACTIVE' } });
        if (user) add({ type: 'USER', refId: user.id, userId: user.id, name: user.fullName, hasEmail: true, hasPhone: false });
      } else if (audience.type === 'ADMINISTRATORS') {
        for (const m of await client.schoolRoleAssignment.findMany({ where: { schoolId, schoolRole: { key: ADMIN_ROLE } }, select: { membership: { select: { userId: true } } } })) administrators.add(m.membership.userId);
      } else if (audience.type === 'ROLE' && audience.roleId) {
        for (const m of await client.schoolRoleAssignment.findMany({ where: { schoolId, schoolRoleId: audience.roleId }, select: { membership: { select: { userId: true } } } })) members.add(m.membership.userId);
      } else if (audience.type === 'GROUP' && audience.groupId) {
        for (const m of await client.notificationGroupMember.findMany({ where: { schoolId, groupId: audience.groupId }, select: { membership: { select: { userId: true } } } })) members.add(m.membership.userId);
      } else if (audience.type === 'USERS') {
        for (const id of audience.userIds ?? []) members.add(id);
      } else if (audience.type === 'GUARDIANS' && payload.studentId) {
        const filter = audience.filter ?? 'ALL';
        const links = await client.studentGuardian.findMany({
          where: {
            schoolId, studentId: payload.studentId, endedOn: null,
            ...(filter === 'PRIMARY' && { isPrimaryContact: true }), ...(filter === 'FINANCIAL' && { hasFinancialResponsibility: true }), ...(filter === 'EDUCATIONAL' && { hasEducationalResponsibility: true }),
          },
          include: { person: true },
        });
        for (const { person } of links) add({ type: 'GUARDIAN', refId: person.id, userId: null, name: nameOf(person), hasEmail: !!person.email, hasPhone: !!(person.phone ?? person.altPhone) });
      } else if (audience.type === 'STUDENT' && payload.studentId) {
        const student = await client.student.findFirst({ where: { id: payload.studentId, schoolId }, include: { person: true } });
        if (student) add({ type: 'STUDENT', refId: student.personId, userId: null, name: nameOf(student.person), hasEmail: !!student.person.email, hasPhone: !!(student.person.phone ?? student.person.altPhone) });
      } else if (audience.type === 'CLASS_TEACHERS' && payload.unitId) {
        const assignments = await client.teachingAssignment.findMany({ where: { schoolId, unitId: payload.unitId, academicYear: { status: 'ACTIVE' }, endedOn: null, startedOn: { lte: await schoolDate(client, schoolId) }, staff: { status: 'ACTIVE' } }, include: { staff: true } });
        for (const { staff } of assignments) {
          if (staff.userId) members.add(staff.userId);
          else add({ type: 'STAFF', refId: staff.id, userId: null, name: nameOf(staff), hasEmail: !!staff.email, hasPhone: !!staff.phone });
        }
      }
    }

    for (const userId of new Set([...members, ...administrators])) {
      if (only && userId !== only) continue;
      const allowed = administrators.has(userId)
        ? (await client.schoolMembership.count({ where: { schoolId, userId, status: 'ACTIVE', user: { status: 'ACTIVE' }, ...VERIFIED_ACCESS } })) > 0
        : await this.memberMayRead(client, schoolId, userId, definition, payload);
      if (!allowed) continue;
      const user = await client.user.findUniqueOrThrow({ where: { id: userId }, select: { fullName: true } });
      const staff = await client.staff.findFirst({ where: { schoolId, userId }, select: { phone: true } });
      add({ type: 'USER', refId: userId, userId, name: user.fullName, hasEmail: true, hasPhone: !!staff?.phone });
    }
    return [...found.values()];
  }
}
