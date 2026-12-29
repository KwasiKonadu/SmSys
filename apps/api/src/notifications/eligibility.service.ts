import { VERIFIED_ACCESS } from '../access/verified-access.js';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { RecipientType } from '../generated/prisma/enums.js';
import { keysOf } from '../procurement/notify.js';
import { mayOpen, viewingRights } from '../procurement/request-support.js';
import { MAX_LEVELS } from '../procurement/workflow-schemas.js';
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
    } else if (eventType === 'procurement.awaiting_approval' && refs.requestId) {
      // Decided or cancelled since: there is nothing left to ask for.
      holds = (await client.procurementRequest.count({ where: { schoolId, id: refs.requestId, status: 'SUBMITTED', currentLevel: Number(refs.level) } })) > 0;
    } else if (eventType.startsWith('procurement.') && payload.userId) {
      holds = (await client.schoolMembership.count({ where: { schoolId, userId: payload.userId, status: 'ACTIVE' } })) > 0;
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
      } else if (audience === 'PROCUREMENT_APPROVERS') {
        // Whoever may approve or reject it. UNION names someone holding both once.
        const deciders = await client.$queryRaw<{ id: string; full_name: string }[]>`
          SELECT u.id, u.full_name FROM (
            SELECT user_id FROM procurement_eligible_approvers(${schoolId}::uuid, 'school.procurement.requests.approve')
            UNION
            SELECT user_id FROM procurement_eligible_approvers(${schoolId}::uuid, 'school.procurement.requests.reject')) e
          JOIN users u ON u.id = e.user_id
          WHERE u.id <> ${payload.refs?.requesterUserId ?? null}::uuid`;
        for (const u of deciders) add({ type: 'USER', refId: u.id, userId: u.id, name: u.full_name, hasEmail: true, hasPhone: false });
      } else if (audience === 'PROCUREMENT_INVOLVED' && payload.refs?.requestId) {
        const { requestId, requesterUserId } = payload.refs;
        // Those who decided on it, and those who were actually told it was waiting for them.
        const [decided, asked] = await Promise.all([
          client.procurementDecision.findMany({ where: { schoolId, requestId }, select: { decidedByUserId: true } }),
          client.notification.findMany({
            where: { schoolId, inApp: true, event: { type: 'procurement.awaiting_approval', dedupeKey: { in: keysOf(requestId, MAX_LEVELS) } } },
            select: { recipientUserId: true },
          }),
        ]);
        const ids = [...decided.map((d) => d.decidedByUserId), ...asked.flatMap((n) => (n.recipientUserId ? [n.recipientUserId] : []))];
        const users = await client.user.findMany({ where: { id: { in: ids, not: requesterUserId }, status: 'ACTIVE' }, select: { id: true, fullName: true } });
        for (const u of users) add({ type: 'USER', refId: u.id, userId: u.id, name: u.fullName, hasEmail: true, hasPhone: false });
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
    const people = [...found.values()];
    const requesterUserId = payload.refs?.requesterUserId;
    if (!requesterUserId) return people;
    // Nothing about a procurement request goes to someone who could not open it now.
    const allowed: Recipient[] = [];
    for (const person of people) {
      if (person.userId && mayOpen(await viewingRights(client, schoolId, person.userId), person.userId, requesterUserId)) allowed.push(person);
    }
    return allowed;
  }
}
