import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SchoolContext } from '../access/school-context.js';
import { AuditService } from '../audit/audit.service.js';
import { type Env, parseOrigins } from '../config/env.validation.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { ContactSubject, PreferenceSource, RecipientType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { conflict, notFound } from '../school-config/config-support.js';
import { nameOf } from '../students/student-support.js';
import { CATEGORIES } from './catalogue.js';
import { maskDestination, normalizePhone } from './render.js';

type Client = Prisma.TransactionClient;
type ExternalChannel = 'EMAIL' | 'SMS';
export interface Addressee { schoolId: string; recipientType: RecipientType; recipientRefId: string }

const LINK_DAYS = 365;
export const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'];
export const START_WORDS = ['START', 'UNSTOP'];
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const addressKey = (address: string) => hash(address.trim().toLowerCase());

/**
 * Email and SMS preferences of contacts, with or without accounts. A contact is opted out if their person or staff
 * record, or the address itself, says so: a school rule or template never changes that.
 */
@Injectable()
export class ContactsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** The address a message would go to now. Numbers are in international form. */
  async address(channel: ExternalChannel, to: Addressee, client: Client = this.prisma) {
    const where = { id: to.recipientRefId, schoolId: to.schoolId };
    let email: string | null | undefined;
    let phone: string | null | undefined;
    if (to.recipientType === 'USER') {
      email = (await client.user.findUnique({ where: { id: to.recipientRefId }, select: { email: true } }))?.email;
      phone = (await client.staff.findFirst({ where: { schoolId: to.schoolId, userId: to.recipientRefId }, select: { phone: true } }))?.phone;
    } else if (to.recipientType === 'STAFF') {
      ({ email, phone } = (await client.staff.findFirst({ where, select: { email: true, phone: true } })) ?? {});
    } else {
      const person = await client.person.findFirst({ where, select: { email: true, phone: true, altPhone: true } });
      email = person?.email;
      phone = person?.phone ?? person?.altPhone;
    }
    if (channel === 'EMAIL') return email ?? null;
    const profile = await client.schoolProfile.findUnique({ where: { schoolId: to.schoolId }, select: { countryCode: true } });
    return normalizePhone(phone, profile?.countryCode ?? '');
  }

  private async subjects(to: Addressee, client: Client): Promise<{ subjectType: ContactSubject; subjectKey: string }[]> {
    if (to.recipientType === 'USER') {
      const staff = await client.staff.findMany({ where: { schoolId: to.schoolId, userId: to.recipientRefId }, select: { id: true } });
      return staff.map((s) => ({ subjectType: 'STAFF', subjectKey: s.id }));
    }
    return [{ subjectType: to.recipientType === 'STAFF' ? 'STAFF' : 'PERSON', subjectKey: to.recipientRefId }];
  }

  private async blocks(client: Client, schoolId: string, channel: ExternalChannel, subjects: { subjectType: ContactSubject; subjectKey: string }[], address: string | null) {
    const either = [
      ...subjects.map((s) => ({ ...s, scopeKey: schoolId })),
      ...(address ? [{ subjectType: 'ADDRESS' as const, subjectKey: addressKey(address), scopeKey: { in: [schoolId, '*'] } }] : []),
    ];
    return either.length ? client.contactPreference.findMany({ where: { channel, allowed: false, OR: either } }) : [];
  }

  async optedOut(to: Addressee, channel: ExternalChannel, address: string) {
    return (await this.blocks(this.prisma, to.schoolId, channel, await this.subjects(to, this.prisma), address)).length > 0;
  }

  /** Writes the current state and its history. Nothing is written when nothing changes. */
  private async write(
    tx: Client,
    change: { schoolId: string | null; subjectType: ContactSubject; subjectKey: string; channel: ExternalChannel; allowed: boolean; source: PreferenceSource; actorUserId?: string; note?: string; providerMessageId?: string },
  ) {
    const { note, providerMessageId, ...state } = change;
    const key = { scopeKey_subjectType_subjectKey_channel: { scopeKey: change.schoolId ?? '*', subjectType: change.subjectType, subjectKey: change.subjectKey, channel: change.channel } };
    const current = await tx.contactPreference.findUnique({ where: key });
    if ((current?.allowed ?? true) === change.allowed) return false;
    await tx.contactPreference.upsert({ where: key, create: { scopeKey: change.schoolId ?? '*', ...state }, update: { allowed: change.allowed, source: change.source, actorUserId: change.actorUserId ?? null } });
    await tx.contactPreferenceChange.create({ data: { ...state, note, providerMessageId } });
    return true;
  }

  // --- Unsubscribe links ---

  async unsubscribeLinks(to: Addressee, address: string) {
    const token = randomBytes(32).toString('base64url');
    await this.prisma.unsubscribeLink.create({
      data: { tokenHash: hash(token), schoolId: to.schoolId, recipientType: to.recipientType, recipientRef: to.recipientRefId, addressHash: addressKey(address), expiresAt: new Date(Date.now() + LINK_DAYS * 86_400_000) },
    });
    const origin = parseOrigins(this.config.get('WEB_ORIGIN', { infer: true }))[0];
    return { page: `${origin}/unsubscribe?token=${token}`, oneClick: `${origin}/api/unsubscribe/one-click?token=${token}` };
  }

  private async link(token: string) {
    const link = await this.prisma.unsubscribeLink.findUnique({ where: { tokenHash: hash(token) }, include: { school: { select: { name: true } } } });
    if (!link || link.expiresAt < new Date()) throw notFound('Link');
    return link;
  }

  async describeLink(token: string) {
    return { school: (await this.link(token)).school.name, channel: 'EMAIL' as const };
  }

  /** Turns email off for the one recipient the link was sent to. It can never turn anything on. */
  async unsubscribe(token: string) {
    const link = await this.link(token);
    const { schoolId, recipientType, recipientRef } = link;
    await this.prisma.$transaction(async (tx) => {
      if (recipientType === 'USER') {
        // An account's choice lives in its own preferences, where its owner can see and change it.
        const off = await tx.notificationPreference.count({ where: { userId: recipientRef, schoolId, channel: 'EMAIL', enabled: false, category: { in: [...CATEGORIES, '*'] } } });
        if (off === CATEGORIES.length + 1) return; // A link followed again records nothing again.
        for (const category of [...CATEGORIES, '*']) {
          const key = { userId_schoolId_category_channel: { userId: recipientRef, schoolId, category, channel: 'EMAIL' as const } };
          await tx.notificationPreference.upsert({ where: key, create: { userId: recipientRef, schoolId, category, channel: 'EMAIL', enabled: false }, update: { enabled: false } });
        }
      } else {
        const base = { schoolId, channel: 'EMAIL' as const, allowed: false, source: 'UNSUBSCRIBE_LINK' as const };
        const person = await this.write(tx, { ...base, subjectType: recipientType === 'STAFF' ? 'STAFF' : 'PERSON', subjectKey: recipientRef });
        const address = await this.write(tx, { ...base, subjectType: 'ADDRESS', subjectKey: link.addressHash });
        if (!person && !address) return;
      }
      await this.audit.record({ type: 'NOTIFICATION_PREFERENCE_CHANGED', schoolId, ...(recipientType === 'USER' && { userId: recipientRef }), metadata: { source: 'unsubscribe_link', channel: 'EMAIL', recipientType, recipientId: recipientRef } }, tx);
    });
    return { unsubscribed: true };
  }

  // --- SMS replies ---

  /** STOP and START from a phone. The sender is shared by all schools, so the choice applies to the number everywhere. */
  async reply(input: { from: string; text: string; id?: string }) {
    const from = input.from.replace(/[\s().-]/g, '');
    const number = normalizePhone(/^[1-9]/.test(from) ? `+${from}` : from, '');
    const word = input.text.trim().split(/\s+/)[0]?.replace(/[^A-Za-z]/g, '').toUpperCase() ?? '';
    const allowed = START_WORDS.includes(word);
    if (!number || (!allowed && !STOP_WORDS.includes(word))) return { handled: false };
    try {
      await this.prisma.$transaction(async (tx) => {
        if (input.id && (await tx.contactPreferenceChange.count({ where: { providerMessageId: input.id } }))) return;
        const changed = await this.write(tx, { schoolId: null, subjectType: 'ADDRESS', subjectKey: addressKey(number), channel: 'SMS', allowed, source: 'SMS_REPLY', providerMessageId: input.id });
        if (changed) await this.audit.record({ type: 'NOTIFICATION_PREFERENCE_CHANGED', metadata: { source: 'sms_reply', channel: 'SMS', allowed, number: maskDestination(number) } }, tx);
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error; // The same reply, delivered twice at once.
    }
    return { handled: true };
  }

  // --- Administration ---

  private async state(client: Client, schoolId: string, subjectType: 'PERSON' | 'STAFF', id: string) {
    const to: Addressee = { schoolId, recipientType: subjectType === 'STAFF' ? 'STAFF' : 'GUARDIAN', recipientRefId: id };
    const channels = {} as Record<ExternalChannel, { address: string | null; allowed: boolean; source: PreferenceSource | null; updatedAt: string | null }>;
    for (const channel of ['EMAIL', 'SMS'] as const) {
      const address = await this.address(channel, to, client);
      const blocks = await this.blocks(client, schoolId, channel, [{ subjectType, subjectKey: id }], address);
      // A choice made by the contact outranks one recorded for them.
      const block = blocks.find((b) => b.source !== 'ADMINISTRATOR') ?? blocks[0];
      channels[channel] = { address: address && maskDestination(address), allowed: !block, source: block?.source ?? null, updatedAt: block?.updatedAt.toISOString() ?? null };
    }
    return channels;
  }

  async list(schoolId: string, q: { kind: 'PERSON' | 'STAFF'; search?: string; page: number; pageSize: number }, seesStudents: boolean) {
    const contains = q.search ? { contains: q.search, mode: 'insensitive' as const } : undefined;
    const names = contains ? [{ firstName: contains }, { lastName: contains }] : undefined;
    const skip = (q.page - 1) * q.pageSize;
    const orderBy = [{ lastName: 'asc' as const }, { firstName: 'asc' as const }, { id: 'asc' as const }];
    let rows: { id: string; name: string; roles: string[] }[];
    let total: number;
    if (q.kind === 'STAFF') {
      const where = { schoolId, userId: null, OR: names };
      const staff = await this.prisma.staff.findMany({ where, orderBy, skip, take: q.pageSize });
      total = await this.prisma.staff.count({ where });
      rows = staff.map((s) => ({ id: s.id, name: nameOf(s), roles: ['Staff without an account'] }));
    } else {
      const where: Prisma.PersonWhereInput = { schoolId, AND: [{ OR: [{ student: { isNot: null } }, { guardianOf: { some: { endedOn: null } } }] }, ...(names ? [{ OR: names }] : [])] };
      const people = await this.prisma.person.findMany({ where, orderBy, skip, take: q.pageSize, include: { student: { select: { id: true } }, guardianOf: { where: { endedOn: null }, include: { student: { include: { person: true } } } } } });
      total = await this.prisma.person.count({ where });
      rows = people.map((p) => ({
        id: p.id, name: nameOf(p),
        roles: [...(p.student ? ['Student'] : []), ...(p.guardianOf.length ? [seesStudents ? `Guardian of ${p.guardianOf.map((g) => nameOf(g.student.person)).join(', ')}` : 'Guardian'] : [])],
      }));
    }
    const items = [];
    for (const row of rows) items.push({ ...row, subjectType: q.kind, channels: await this.state(this.prisma, schoolId, q.kind, row.id) });
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  private async contact(client: Client, schoolId: string, subjectType: 'PERSON' | 'STAFF', id: string) {
    const found = subjectType === 'STAFF'
      ? await client.staff.count({ where: { id, schoolId } })
      : await client.person.count({ where: { id, schoolId, OR: [{ student: { isNot: null } }, { guardianOf: { some: {} } }] } });
    if (!found) throw notFound('Contact');
  }

  async set(school: SchoolContext, subjectType: 'PERSON' | 'STAFF', id: string, input: { channel: ExternalChannel; allowed: boolean; note?: string; confirmConsent?: boolean }) {
    const { schoolId, userId } = school;
    const { channel, allowed, note } = input;
    await this.prisma.$transaction(async (tx) => {
      await this.contact(tx, schoolId, subjectType, id);
      const address = await this.address(channel, { schoolId, recipientType: subjectType === 'STAFF' ? 'STAFF' : 'GUARDIAN', recipientRefId: id }, tx);
      const change = { schoolId, channel, allowed, source: 'ADMINISTRATOR' as const, actorUserId: userId, note };
      let changed = false;
      if (allowed) {
        const blocks = await this.blocks(tx, schoolId, channel, [{ subjectType, subjectKey: id }], address);
        if (blocks.some((b) => b.scopeKey === '*')) throw conflict('SMS_REPLY_OPT_OUT', 'This number replied STOP. Only a START reply from that phone can turn SMS back on.');
        if (blocks.some((b) => b.source !== 'ADMINISTRATOR') && !(input.confirmConsent && note)) {
          throw conflict('CONSENT_REQUIRED', 'This contact opted out themselves. Confirm that they asked to receive messages again, and note how.');
        }
        for (const block of blocks) changed = (await this.write(tx, { ...change, subjectType: block.subjectType, subjectKey: block.subjectKey })) || changed;
      } else {
        changed = await this.write(tx, { ...change, subjectType, subjectKey: id });
      }
      if (changed) await this.audit.record({ type: 'NOTIFICATION_PREFERENCE_CHANGED', schoolId, actorUserId: userId, metadata: { source: 'administrator', channel, allowed, subjectType, subjectId: id } }, tx);
    });
    return { channels: await this.state(this.prisma, schoolId, subjectType, id) };
  }

  async history(schoolId: string, subjectType: 'PERSON' | 'STAFF', id: string) {
    await this.contact(this.prisma, schoolId, subjectType, id);
    const to: Addressee = { schoolId, recipientType: subjectType === 'STAFF' ? 'STAFF' : 'GUARDIAN', recipientRefId: id };
    const addresses = (await Promise.all([this.address('EMAIL', to), this.address('SMS', to)])).filter((a): a is string => !!a).map(addressKey);
    const rows = await this.prisma.contactPreferenceChange.findMany({
      where: { OR: [{ schoolId, subjectType, subjectKey: id }, { subjectType: 'ADDRESS', subjectKey: { in: addresses }, OR: [{ schoolId }, { schoolId: null }] }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const actors = await this.prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.actorUserId ? [r.actorUserId] : [])) } }, select: { id: true, fullName: true } });
    return {
      items: rows.map((r) => ({ channel: r.channel, allowed: r.allowed, source: r.source, actor: actors.find((a) => a.id === r.actorUserId)?.fullName ?? null, note: r.note, at: r.createdAt.toISOString() })),
    };
  }

  /** The channels on which an address of this account is opted out, whatever its own preferences say. */
  async accountBlocks(userId: string, schoolId: string) {
    const to: Addressee = { schoolId, recipientType: 'USER', recipientRefId: userId };
    const blocked: ExternalChannel[] = [];
    for (const channel of ['EMAIL', 'SMS'] as const) {
      const address = await this.address(channel, to);
      if (address && (await this.optedOut(to, channel, address))) blocked.push(channel);
    }
    return blocked;
  }

  purgeLinks(now = new Date()) {
    return this.prisma.unsubscribeLink.deleteMany({ where: { expiresAt: { lt: now } } });
  }
}
