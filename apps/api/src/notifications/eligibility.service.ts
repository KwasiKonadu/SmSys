import { VERIFIED_ACCESS } from '../access/verified-access.js';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { RecipientType } from '../generated/prisma/enums.js';
import { nameOf } from '../students/student-support.js';
import { type AudienceType, CHANNELS, type Channel, type EventDefinition } from './catalogue.js';

type Client = Prisma.TransactionClient;
export interface Payload { studentId?: string; unitId?: string; userId?: string; refs?: Record<string, string>; vars: Record<string, string> }
export interface Recipient { type: RecipientType; refId: string; userId: string | null; name: string; hasEmail: boolean; hasPhone: boolean }
export interface Plan { channels: Channel[]; audiences: readonly AudienceType[] }

const ADMIN_ROLE = 'school_admin';

/**
 * Who is told about an event, as of now. Used when messages are created and again immediately before anything is
 * sent, so that a change made since (a guardian ended, a payment reversed) is honoured.
 */
@Injectable()
export class EligibilityService {
  /** Every message goes out on every channel the recipient can be reached by; the rest are left out when it is made. */
  plan(definition: EventDefinition): Plan {
    return { channels: [...CHANNELS], audiences: definition.audiences };
  }

  /** Why nothing about this event may be sent any more: the school is suspended, or the fact it announced no longer holds. */
  async withdrawn(client: Client, schoolId: string, eventType: string, definition: EventDefinition, payload: Payload) {
    const school = await client.school.findUniqueOrThrow({ where: { id: schoolId }, select: { status: true } });
    if (school.status === 'SUSPENDED' && !definition.mandatory) return 'SCHOOL_SUSPENDED';
    const refs = payload.refs ?? {};
    let holds = true;
    if (eventType === 'fee.payment_received' && refs.paymentId) {
      holds = (await client.feePayment.count({ where: { schoolId, id: refs.paymentId, reversal: null } })) > 0;
    } else if (eventType === 'student.suspended' && refs.suspensionId) {
      holds = (await client.studentSuspension.count({ where: { schoolId, id: refs.suspensionId, liftedAt: null } })) > 0;
    } else if (eventType === 'school.status_changed') {
      holds = school.status.toLowerCase().replaceAll('_', ' ') === payload.vars.school_status;
    }
    return holds ? null : 'SUPERSEDED';
  }

  /** The people an event's audiences name now. `only` limits the work to one recipient. */
  async recipients(client: Client, schoolId: string, payload: Payload, audiences: readonly AudienceType[], only?: string) {
    const found = new Map<string, Recipient>();
    const add = (r: Recipient) => { if ((!only || r.refId === only) && !found.has(`${r.type}:${r.refId}`)) found.set(`${r.type}:${r.refId}`, r); };
    const administrators = new Set<string>();
    const primaryGuardians = async () => {
      if (!payload.studentId) return [];
      const links = await client.studentGuardian.findMany({ where: { schoolId, studentId: payload.studentId, endedOn: null, isPrimaryContact: true }, include: { person: true } });
      return links.map((l) => l.person);
    };
    const student = async () => (payload.studentId ? client.student.findFirst({ where: { id: payload.studentId, schoolId }, include: { person: true } }) : null);

    for (const audience of audiences) {
      if (audience === 'SUBJECT_USER' && payload.userId) {
        const user = await client.user.findFirst({ where: { id: payload.userId, status: 'ACTIVE' } });
        if (user) add({ type: 'USER', refId: user.id, userId: user.id, name: user.fullName, hasEmail: true, hasPhone: false });
      } else if (audience === 'ADMINISTRATORS') {
        for (const m of await client.schoolRoleAssignment.findMany({ where: { schoolId, schoolRole: { key: ADMIN_ROLE } }, select: { membership: { select: { userId: true } } } })) administrators.add(m.membership.userId);
      } else if (audience === 'PRIMARY_GUARDIAN') {
        for (const person of await primaryGuardians()) add({ type: 'GUARDIAN', refId: person.id, userId: null, name: nameOf(person), hasEmail: !!person.email, hasPhone: !!(person.phone ?? person.altPhone) });
      } else if (audience === 'STUDENT') {
        const s = await student();
        if (s) add({ type: 'STUDENT', refId: s.personId, userId: null, name: nameOf(s.person), hasEmail: !!s.person.email, hasPhone: !!(s.person.phone ?? s.person.altPhone) });
      } else if (audience === 'ENROLMENT_EMAIL') {
        // The address given for the student; when there is none, the primary guardian's. Email only.
        const s = await student();
        if (s?.person.email) add({ type: 'STUDENT', refId: s.personId, userId: null, name: nameOf(s.person), hasEmail: true, hasPhone: false });
        else for (const person of await primaryGuardians()) add({ type: 'GUARDIAN', refId: person.id, userId: null, name: nameOf(person), hasEmail: !!person.email, hasPhone: false });
      }
    }

    for (const userId of administrators) {
      if (only && userId !== only) continue;
      if ((await client.schoolMembership.count({ where: { schoolId, userId, status: 'ACTIVE', user: { status: 'ACTIVE' }, ...VERIFIED_ACCESS } })) === 0) continue;
      const user = await client.user.findUniqueOrThrow({ where: { id: userId }, select: { fullName: true } });
      const staff = await client.staff.findFirst({ where: { schoolId, userId }, select: { phone: true } });
      add({ type: 'USER', refId: userId, userId, name: user.fullName, hasEmail: true, hasPhone: !!staff?.phone });
    }
    return [...found.values()];
  }
}
