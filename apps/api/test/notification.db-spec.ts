import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { vi } from 'vitest';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import '../src/access/permissions/index.js';
import { AuditService } from '../src/audit/audit.service.js';
import { announce } from '../src/notifications/announce.js';
import { DeliveryService } from '../src/notifications/delivery.service.js';
import { FanOutService } from '../src/notifications/fanout.service.js';
import { CHANNEL_PROVIDERS, type ChannelProvider, type OutgoingMessage, type SendResult } from '../src/notifications/providers.js';
import { NotificationWorker } from '../src/notifications/worker.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { as } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, ORIGIN, truncateAll } from './support/test-app.js';

const ALL_SCHOOL = permissionCatalog.list('SCHOOL').map((p) => p.key);
const NOTIFICATION = ALL_SCHOOL.filter((k) => k.startsWith('school.notifications.'));
const PUSH_KEY = randomBytes(32).toString('base64');
const SMS_SECRET = 'test-inbound-secret-of-at-least-32-characters';

class FakeProvider implements ChannelProvider {
  readonly name = 'fake';
  sent: OutgoingMessage[] = [];
  results: SendResult[] = [];
  constructor(readonly channel: 'EMAIL' | 'SMS' | 'PUSH') {}
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return this.results.shift() ?? { ok: true as const, reference: `${this.channel}-${this.sent.length}` };
  }
}

describe('Notifications', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;
  let fanOut: FanOutService;
  let delivery: DeliveryService;
  const email = new FakeProvider('EMAIL');
  const sms = new FakeProvider('SMS');
  const push = new FakeProvider('PUSH');
  const providers: ChannelProvider[] = [email, sms, push];

  beforeAll(async () => {
    app = await createTestApp({ NOTIFICATION_ENCRYPTION_KEY: PUSH_KEY, VAPID_PUBLIC_KEY: 'B'.repeat(87), SMS_INBOUND_SECRET: SMS_SECRET }, [], (b) => b.overrideProvider(CHANNEL_PROVIDERS).useValue(providers));
    prisma = app.get(PrismaService);
    fanOut = app.get(FanOutService);
    delivery = app.get(DeliveryService);
    fixtures = new Fixtures(prisma);
    migrator = await connectMigrator();
  });
  beforeEach(async () => {
    await truncateAll(migrator);
    for (const p of [email, sms, push]) { p.sent = []; p.results = []; }
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  let counter = 0;
  async function world(name = 'Bright Academy') {
    const n = ++counter;
    const school = await fixtures.school(name);
    await migrator.query(`INSERT INTO school_profiles (school_id, country_code, updated_at) VALUES ($1, 'GH', now())`, [school.id]).catch(() => undefined);
    const person = async (label: string, permissions: string[]) => {
      const user = await fixtures.user({ email: `${label}${n}@example.test`, fullName: `${label} ${n}` });
      const membership = await fixtures.schoolMember(user.id, school.id, permissions);
      return { user, membership, client: as(app, await login(app, user.email)) };
    };
    const narrow: Record<string, Awaited<ReturnType<typeof person>>> = {};
    for (const key of NOTIFICATION) narrow[key] = await person(key.replace(/\W/g, ''), [key]);
    const student = await prisma.person.create({ data: { schoolId: school.id, firstName: 'Kofi', lastName: 'Owusu' } });
    const pupil = await prisma.student.create({ data: { schoolId: school.id, personId: student.id, admissionNumber: `A-${n}`, admissionKey: `a-${n}`, status: 'ACTIVE' } });
    const guardian = async (firstName: string, contact: { email?: string; phone?: string }, flags: Record<string, boolean> = {}) => {
      const p = await prisma.person.create({ data: { schoolId: school.id, firstName, lastName: 'Owusu', ...contact } });
      await prisma.studentGuardian.create({ data: { schoolId: school.id, studentId: pupil.id, personId: p.id, relationshipType: 'OTHER', relationshipLabel: 'Aunt', startedOn: new Date('2026-01-01'), ...flags } });
      return p;
    };
    return { id: school.id, name, base: `/schools/${school.id}/notifications`, admin: await person('admin', ALL_SCHOOL), member: await person('member', ['school.profile.read']), narrow, studentId: pupil.id, guardian };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const rule = (w: World, type: string, body: Record<string, unknown>) =>
    w.admin.client.put(`${w.base}/rules/${type}`).send({ enabled: true, channels: ['IN_APP', 'EMAIL', 'SMS'], audiences: [{ type: 'GUARDIANS' }], ...body });
  const absent = (w: World, key: string = randomUUID()) =>
    prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'attendance.absent', dedupeKey: key, studentId: w.studentId, vars: { class_name: 'Class A', date: '2026-09-07' } }]));
  const drain = async () => { while (await fanOut.next()); };
  const work = async () => { await drain(); await delivery.deliverDue(100); };
  const deliveries = (w: World) => prisma.notificationDelivery.findMany({ where: { schoolId: w.id }, include: { notification: true, attemptLog: { orderBy: { attempt: 'asc' } } }, orderBy: [{ id: 'asc' }] });
  const of = async (w: World, channel: string) => (await deliveries(w)).filter((d) => d.channel === channel);
  const due = () => migrator.query(`UPDATE notification_deliveries SET next_attempt_at = now() - interval '1 second' WHERE status IN ('PENDING','RETRY_SCHEDULED')`);
  const audits = (w: World, type: string) => prisma.auditEvent.findMany({ where: { schoolId: w.id, type: type as never } });
  const inbox = (who: World['admin'], query = {}) => who.client.get('/me/notifications').query(query);

  describe('events, rules and recipients', () => {
    it('tells nobody until the school turns an event on, and sends only to the recipients it chose', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test', phone: '024 123 4567' }, { isPrimaryContact: true });
      await w.guardian('Yaw', { email: 'yaw@example.test' });
      await absent(w);
      await work();
      expect(await deliveries(w)).toEqual([]);

      await rule(w, 'attendance.absent', { audiences: [{ type: 'GUARDIANS', filter: 'PRIMARY' }] }).expect(200);
      await absent(w);
      await work();
      expect(email.sent.map((m) => m.to)).toEqual(['ama@example.test']);
      expect(sms.sent.map((m) => m.to)).toEqual(['+233241234567']);
      expect(email.sent[0].body).toMatch(/^Kofi Owusu was recorded absent from Class A on 2026-09-07\.\n\nTo stop these emails: http\S+\/unsubscribe\?token=\S+$/);
      expect(email.sent[0].unsubscribeUrl).toContain('/api/unsubscribe/one-click?token=');
      expect(sms.sent[0].body).toMatch(/ Reply STOP to opt out$/);
      const rows = await deliveries(w);
      expect(rows.map((d) => [d.channel, d.status, d.skipReason])).toEqual([['IN_APP', 'SKIPPED', 'NO_ACCOUNT'], ['EMAIL', 'SENT', null], ['SMS', 'SENT', null]]);
      expect(rows[1]).toMatchObject({ providerReference: 'EMAIL-1', provider: 'fake', destinationHint: 'a***@example.test', attempts: 1 });
      expect(rows[1].attemptLog).toMatchObject([{ attempt: 1, outcome: 'ACCEPTED' }]);
      // The address itself is not copied into the notification records.
      const stored = await migrator.query(`SELECT row_to_json(d)::text || row_to_json(n)::text AS t FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id`);
      expect(stored.rows.map((r) => r.t).join()).not.toMatch(/ama@example|241234567/);
    });

    it('records a missing address or provider as skipped without failing the rest', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' });
      await w.guardian('Esi', {});
      await rule(w, 'attendance.absent', { channels: ['EMAIL', 'SMS', 'PUSH'] }).expect(200);
      await absent(w);
      providers.splice(providers.indexOf(sms), 1);
      try {
        await work();
      } finally {
        providers.splice(1, 0, sms);
      }
      const summary = (await deliveries(w)).map((d) => `${d.notification.recipientName}:${d.channel}:${d.status}:${d.skipReason}`).sort();
      expect(summary).toEqual([
        'Ama Owusu:EMAIL:SENT:null', 'Ama Owusu:PUSH:SKIPPED:NO_SUBSCRIPTION', 'Ama Owusu:SMS:SKIPPED:CHANNEL_UNAVAILABLE',
        'Esi Owusu:EMAIL:SKIPPED:NO_ADDRESS', 'Esi Owusu:PUSH:SKIPPED:NO_SUBSCRIPTION', 'Esi Owusu:SMS:SKIPPED:CHANNEL_UNAVAILABLE',
      ]);
    });

    it('requires members to be active and permitted to see the originating records', async () => {
      const w = await world();
      const join = async (label: string, permissions: string[], extra: Record<string, unknown> = {}) => {
        const user = await fixtures.user({ email: `${label}@x.test`, fullName: label, ...extra });
        await fixtures.schoolMember(user.id, w.id, permissions);
        return user;
      };
      const ok = await join('ok', ['school.attendance.read', 'school.attendance.scope.all']);
      const blind = await join('blind', ['school.profile.read']);
      const disabled = await join('disabled', ['school.attendance.read'], { status: 'DEACTIVATED' });
      const group = (await w.admin.client.post(`${w.base}/groups`).send({ name: 'Office', userIds: [ok.id, blind.id] }).expect(201)).body.groups[0];
      await w.admin.client.post(`${w.base}/groups`).send({ name: 'Disabled', userIds: [disabled.id, randomUUID()] }).expect(400);
      await rule(w, 'attendance.absent', { channels: ['IN_APP'], audiences: [{ type: 'GROUP', groupId: group.id }, { type: 'USERS', userIds: [ok.id] }] }).expect(200);
      await absent(w);
      await work();
      expect((await deliveries(w)).map((d) => [d.notification.recipientUserId, d.status])).toEqual([[ok.id, 'DELIVERED']]);
      expect((await w.admin.client.delete(`${w.base}/groups/${group.id}`).expect(409)).body.code).toBe('GROUP_IN_USE');
    });

    it('rejects audiences an event does not allow, roles of other schools and mandatory events', async () => {
      const w = await world();
      const other = await world('Other School');
      const foreignRole = await prisma.schoolRole.findFirstOrThrow({ where: { schoolId: other.id } });
      await rule(w, 'exam.results_approved', {}).expect(400);
      await rule(w, 'attendance.absent', { audiences: [{ type: 'ROLE', roleId: foreignRole.id }] }).expect(400);
      await rule(w, 'attendance.absent', { audiences: [{ type: 'USERS', userIds: [other.member.user.id] }] }).expect(400);
      await rule(w, 'attendance.absent', { audiences: [] }).expect(400);
      expect((await rule(w, 'school.status_changed', {}).expect(409)).body.code).toBe('MANDATORY_EVENT');
      await rule(w, 'no.such', {}).expect(404);
    });

    it('holds external messages until the batching window', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' });
      await rule(w, 'attendance.absent', { channels: ['EMAIL'], batchMinutes: 1440 }).expect(200);
      await absent(w);
      await work();
      expect(email.sent).toEqual([]);
      expect((await of(w, 'EMAIL'))[0].nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    });
  });

  describe('class teachers', () => {
    it('are those assigned to the class in the active year, with or without an account', async () => {
      const w = await world();
      const admin = w.admin.client;
      const base = `/schools/${w.id}`;
      const kind = (await admin.post(`${base}/structure/kinds`).send({ name: 'Class' }).expect(201)).body;
      const unit = (await admin.post(`${base}/structure/units`).send({ kindId: kind.id, name: 'Class A' }).expect(201)).body;
      const assign = async (name: string, yearName: string, activate: boolean) => {
        const year = (await admin.post(`${base}/academic-years`).send({ name: yearName, startDate: `${yearName.slice(0, 4)}-09-01`, endDate: `${yearName.slice(5)}-07-31` }).expect(201)).body;
        if (activate) await admin.post(`${base}/academic-years/${year.id}/activate`).send({}).expect(200);
        const staff = await prisma.staff.create({ data: { schoolId: w.id, firstName: name, lastName: 'Teacher', email: `${name}@example.test`, staffNumber: name, staffNumberKey: name, staffType: 'TEACHING', status: 'ACTIVE' } });
        await prisma.teachingAssignment.create({ data: { schoolId: w.id, staffId: staff.id, academicYearId: year.id, unitId: unit.id, startedOn: new Date('2026-09-01') } });
      };
      await assign('current', '2026/2027', true);
      await assign('planned', '2027/2028', false);
      await rule(w, 'attendance.absent', { channels: ['EMAIL'], audiences: [{ type: 'CLASS_TEACHERS' }] }).expect(200);
      await prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'attendance.absent', dedupeKey: 'teachers', studentId: w.studentId, unitId: unit.id, vars: {} }]));
      await work();
      expect(email.sent.map((m) => m.to)).toEqual(['current@example.test']);
    });
  });

  describe('outbox and worker', () => {
    async function ready(channels = ['EMAIL']) {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' });
      await rule(w, 'attendance.absent', { channels }).expect(200);
      return w;
    }

    it('stores an event only when the business transaction commits, and only once', async () => {
      const w = await ready();
      await expect(prisma.$transaction(async (tx) => {
        await announce(tx, [{ schoolId: w.id, type: 'attendance.absent', dedupeKey: 'k', studentId: w.studentId }]);
        throw new Error('rolled back');
      })).rejects.toThrow('rolled back');
      expect(await prisma.notificationEvent.count()).toBe(0);
      await absent(w, 'k');
      await absent(w, 'k');
      expect(await prisma.notificationEvent.count()).toBe(1);
      await Promise.all([drain(), drain(), drain()]);
      expect(await prisma.notification.count()).toBe(1);
      expect(email.sent).toEqual([]); // fanning out never calls a provider
    });

    it('lets concurrent workers claim each delivery once', async () => {
      const w = await ready();
      for (let i = 0; i < 12; i++) await absent(w);
      await drain();
      const claims = await Promise.all([delivery.claim(5), delivery.claim(5), delivery.claim(5)]);
      const ids = claims.flat().map((d) => d.id);
      expect(ids).toHaveLength(12);
      expect(new Set(ids).size).toBe(12);
      expect(await delivery.claim(5)).toEqual([]);
    });

    it('retries temporary failures with growing delays, then leaves them failed', async () => {
      const w = await ready();
      await absent(w);
      email.results = Array.from({ length: 9 }, () => ({ ok: false as const, permanent: false, category: 'PROVIDER_UNAVAILABLE', detail: 'HTTP 503' }));
      await work();
      let [row] = await of(w, 'EMAIL');
      expect(row).toMatchObject({ status: 'RETRY_SCHEDULED', attempts: 1, failureCategory: 'PROVIDER_UNAVAILABLE' });
      expect(row.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(50_000);
      await delivery.deliverDue();
      expect(email.sent).toHaveLength(1); // not before its time
      for (let i = 0; i < 6; i++) { await due(); await delivery.deliverDue(); }
      [row] = await of(w, 'EMAIL');
      expect(row).toMatchObject({ status: 'FAILED', attempts: 5, nextAttemptAt: null });
      expect(row.attemptLog).toHaveLength(5);
      expect(email.sent).toHaveLength(5);
      expect(new Set(email.sent.map((m) => m.idempotencyKey))).toEqual(new Set([row.id]));
    });

    it('does not retry a permanent failure', async () => {
      const w = await ready();
      await absent(w);
      email.results = [{ ok: false, permanent: true, category: 'PROVIDER_REFUSED', detail: 'HTTP 400' }];
      await work();
      await due();
      await delivery.deliverDue();
      expect((await of(w, 'EMAIL'))[0]).toMatchObject({ status: 'FAILED', attempts: 1 });
      expect(email.sent).toHaveLength(1);
    });

    it('recovers an abandoned claim, and ignores the late answer of the worker that lost it', async () => {
      const w = await ready();
      await absent(w);
      await drain();
      const [stale] = await delivery.claim();
      expect(await delivery.claim()).toEqual([]);
      await migrator.query(`UPDATE notification_deliveries SET lease_expires_at = now() - interval '1 second'`);
      const [fresh] = await delivery.claim();
      expect(fresh).toMatchObject({ id: stale.id, attempts: 2 });
      await delivery.complete(stale, { ok: false, permanent: true, category: 'LATE' });
      expect((await of(w, 'EMAIL'))[0]).toMatchObject({ status: 'PROCESSING', attemptLog: [] });
      await delivery.deliver(fresh);
      expect((await of(w, 'EMAIL'))[0]).toMatchObject({ status: 'SENT' });
    });

    it('keeps an event that cannot be processed and marks it failed after repeated tries', async () => {
      const w = await ready();
      await absent(w);
      vi.spyOn(fanOut as never as { expand: () => Promise<void> }, 'expand').mockRejectedValue(new Error('boom'));
      for (let i = 0; i < 5; i++) {
        await migrator.query(`UPDATE notification_events SET next_attempt_at = now() - interval '1 second'`);
        await fanOut.next();
      }
      expect(await prisma.notificationEvent.findFirstOrThrow()).toMatchObject({ status: 'FAILED', attempts: 5 });
      expect(await prisma.notification.count()).toBe(0);
    });

    it('runs a whole round and erases old external message text', async () => {
      const w = await ready(['IN_APP', 'EMAIL']);
      await absent(w);
      const worker = app.get(NotificationWorker);
      await worker.tick();
      expect(email.sent).toHaveLength(1);
      await worker.purge(new Date(Date.now() + 91 * 86_400_000));
      expect((await deliveries(w)).map((d) => [d.channel, d.body === null])).toEqual([['IN_APP', false], ['EMAIL', true]]);
    });
  });

  describe('templates', () => {
    it('validates, versions and never rewrites what was already created', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' });
      await rule(w, 'attendance.absent', { channels: ['EMAIL'] }).expect(200);
      const url = `${w.base}/templates/attendance.absent/EMAIL`;
      const bad = await w.admin.client.put(url).send({ name: 'T1', subject: '{{amount}}', body: '{{ 7*7 }}' }).expect(400);
      expect(bad.body.code).toBe('TEMPLATE_INVALID');
      expect((await w.admin.client.post(`${url}/preview`).send({ name: 'T1', subject: 'S', body: '{{student_name}}' }).expect(200)).body.body).toBe('[student name]');
      await w.admin.client.put(url).send({ name: 'Absence', subject: 'Absent', body: 'Dear {{recipient_name}}: {{student_name}} v1' }).expect(200);
      await absent(w);
      await drain();
      const saved = (await w.admin.client.put(url).send({ name: 'Absence', subject: 'Absent', body: '{{student_name}} v2' }).expect(200)).body.items[0];
      expect(saved.version).toBe(2);
      expect(saved.history.map((v: { version: number }) => v.version)).toEqual([2, 1]);
      await absent(w);
      await work();
      expect(email.sent.map((m) => m.body.split('\n\n')[0])).toEqual(['Dear Ama Owusu: Kofi Owusu v1', 'Kofi Owusu v2']);
      const rows = await prisma.notificationDelivery.findMany({ include: { templateVersion: true }, orderBy: { id: 'asc' } });
      expect(rows.map((r) => r.templateVersion!.version)).toEqual([1, 2]);
      // An inactive template falls back to the built-in text.
      await w.admin.client.put(url).send({ name: 'Absence', subject: 'Absent', body: '{{student_name}} v2', active: false }).expect(200);
      await absent(w);
      await work();
      expect(email.sent[2].body).toContain('was recorded absent');
      await expect(migrator.query(`UPDATE notification_template_versions SET body = 'x'`)).rejects.toThrow(/cannot be changed/);
      await expect(migrator.query(`UPDATE notifications SET body = 'x'`)).rejects.toThrow(/cannot be changed/);
      await expect(migrator.query(`DELETE FROM notification_delivery_attempts`)).rejects.toThrow(/cannot be changed/);
    });
  });

  describe('a person’s own notifications and preferences', () => {
    async function inApp() {
      const w = await world();
      const reader = w.admin;
      await rule(w, 'attendance.absent', { channels: ['IN_APP', 'EMAIL'], audiences: [{ type: 'USERS', userIds: [reader.user.id] }] }).expect(200);
      return w;
    }

    it('lists, pages, filters and marks read only my own', async () => {
      const w = await inApp();
      for (let i = 0; i < 3; i++) await absent(w);
      await work();
      const page = (await inbox(w.admin, { pageSize: 2 }).expect(200)).body;
      expect(page).toMatchObject({ total: 3, unread: 3 });
      expect(page.items).toHaveLength(2);
      const id = page.items[0].id as string;
      await w.member.client.post(`/me/notifications/${id}/read`).send({}).expect(404);
      expect((await w.member.client.post('/me/notifications/read-all').send({ ids: [id] }).expect(200)).body.unread).toBe(0);
      expect((await inbox(w.member).expect(200)).body.items).toEqual([]);
      expect((await w.admin.client.post(`/me/notifications/${id}/read`).send({}).expect(200)).body.unread).toBe(2);
      expect((await inbox(w.admin, { unread: 'false' }).expect(200)).body.total).toBe(1);
      expect((await w.admin.client.post('/me/notifications/read-all').send({}).expect(200)).body.unread).toBe(0);
      // Leaving the school hides its notifications without deleting them.
      await prisma.schoolMembership.update({ where: { id: w.admin.membership.id }, data: { status: 'SUSPENDED' } });
      expect((await inbox(w.admin).expect(200)).body.total).toBe(0);
      expect(await prisma.notification.count()).toBe(3);
    });

    it('respects preferences, except for mandatory notices', async () => {
      const w = await inApp();
      const save = (preferences: unknown[]) => w.admin.client.put('/me/notifications/preferences').send({ schoolId: w.id, preferences });
      await save([{ category: '*', channel: 'EMAIL', enabled: false }, { category: 'attendance', channel: 'IN_APP', enabled: false }]).expect(200);
      await absent(w);
      await work();
      expect((await deliveries(w)).map((d) => [d.channel, d.skipReason])).toEqual([['IN_APP', 'PREFERENCE_OFF'], ['EMAIL', 'PREFERENCE_OFF']]);
      expect((await inbox(w.admin).expect(200)).body.total).toBe(0);
      await save([{ category: 'administration', channel: 'EMAIL', enabled: false }]).expect(200);
      // Mandatory status notices go to the school's administrators.
      const administrators = await prisma.schoolRole.create({ data: { schoolId: w.id, key: 'school_admin', name: 'School administrator' } });
      await prisma.schoolRoleAssignment.create({ data: { schoolId: w.id, membershipId: w.admin.membership.id, schoolRoleId: administrators.id } });
      // A status notice is only sent while it is still true.
      await prisma.school.update({ where: { id: w.id }, data: { status: 'SUSPENDED', statusBeforeSuspension: 'APPROVED' } });
      await prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'school.status_changed', dedupeKey: 's', vars: { school_status: 'suspended' } }]));
      await work();
      expect((await inbox(w.admin).expect(200)).body.total).toBe(1);
      expect(await audits(w, 'NOTIFICATION_PREFERENCE_CHANGED')).toHaveLength(2);
      const other = await world('Other School');
      await w.admin.client.get('/me/notifications/preferences').query({ schoolId: other.id }).expect(404);
      await w.admin.client.put('/me/notifications/preferences').send({ schoolId: other.id, preferences: [{ category: '*', channel: 'SMS', enabled: false }] }).expect(404);
    });

    it('registers, revokes and invalidates push subscriptions, never returning secrets', async () => {
      const w = await inApp();
      await rule(w, 'attendance.absent', { channels: ['PUSH'], audiences: [{ type: 'USERS', userIds: [w.admin.user.id] }] }).expect(200);
      const body = (path: string) => ({ endpoint: `https://fcm.googleapis.com/${path}`, keys: { p256dh: 'p'.repeat(40), auth: 'a'.repeat(16) }, label: path });
      const subscribe = (path: string, who = w.admin) => who.client.post('/me/notifications/push-subscriptions').send(body(path));
      await w.admin.client.post('/me/notifications/push-subscriptions').send({ ...body('x'), endpoint: 'https://internal.example/x' }).expect(400);
      await subscribe('one').expect(201);
      await subscribe('one').expect(201);
      const list = (await subscribe('two').expect(201)).body;
      expect(list.items).toHaveLength(2);
      expect(JSON.stringify(list)).not.toContain('fcm.googleapis');
      const stored = await migrator.query('SELECT secret, endpoint_hash FROM push_subscriptions');
      expect(JSON.stringify(stored.rows)).not.toContain('fcm.googleapis');
      await w.member.client.delete(`/me/notifications/push-subscriptions/${list.items[0].id}`).expect(404);

      await absent(w);
      push.results = [{ ok: false, permanent: true, category: 'SUBSCRIPTION_GONE', goneSubscription: true }];
      await work();
      expect((await of(w, 'PUSH'))[0].status).toBe('SENT'); // the other device accepted
      expect(await prisma.pushSubscription.count({ where: { revokedAt: null } })).toBe(1);
      const left = (await w.admin.client.get('/me/notifications/push-subscriptions').expect(200)).body.items[0];
      await w.admin.client.delete(`/me/notifications/push-subscriptions/${left.id}`).expect(200);
      await absent(w);
      await work();
      expect((await of(w, 'PUSH'))[1]).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_SUBSCRIPTION' });
      expect((await prisma.auditEvent.findMany({ where: { type: 'PUSH_SUBSCRIPTION_CHANGED' } })).length).toBeGreaterThanOrEqual(4);
    });
  });

  describe('administration', () => {
    async function failed() {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' });
      await rule(w, 'attendance.absent', { channels: ['EMAIL'] }).expect(200);
      await absent(w);
      email.results = [{ ok: false, permanent: true, category: 'PROVIDER_REFUSED', detail: 'HTTP 400' }];
      await work();
      return { w, id: (await of(w, 'EMAIL'))[0].id };
    }

    it('filters history, shows attempts and retries or cancels eligible deliveries', async () => {
      const { w, id } = await failed();
      const list = async (query: Record<string, string>) => (await w.admin.client.get(`${w.base}/activity`).query(query).expect(200)).body;
      expect((await list({ status: 'FAILED', channel: 'EMAIL', eventType: 'attendance.absent', recipient: 'ama' })).total).toBe(1);
      expect((await list({ status: 'SENT' })).total).toBe(0);
      expect((await list({ from: '2000-01-01', to: '2000-01-02' })).total).toBe(0);
      expect(JSON.stringify(await list({}))).not.toContain('ama@example.test');
      const detail = (await w.admin.client.get(`${w.base}/deliveries/${id}`).expect(200)).body;
      expect(detail).toMatchObject({ retryable: true, destinationHint: 'a***@example.test', history: [{ outcome: 'PERMANENT_FAILURE', detail: 'HTTP 400' }] });
      expect(detail.content.body).toContain('Kofi');
      // Without the right to see attendance, the message text is withheld.
      const historian = w.narrow['school.notifications.history.read'];
      expect((await historian.client.get(`${w.base}/deliveries/${id}`).expect(200)).body.content).toBeNull();

      expect((await w.admin.client.post(`${w.base}/deliveries/${id}/retry`).send({}).expect(200)).body.status).toBe('PENDING');
      expect((await w.admin.client.post(`${w.base}/deliveries/${id}/retry`).send({}).expect(409)).body.code).toBe('NOT_RETRYABLE');
      expect((await w.admin.client.post(`${w.base}/deliveries/${id}/cancel`).send({}).expect(200)).body.status).toBe('CANCELLED');
      await delivery.deliverDue();
      expect(email.sent).toHaveLength(1);
      expect((await w.admin.client.post(`${w.base}/deliveries/${id}/cancel`).send({}).expect(409)).body.code).toBe('NOT_CANCELLABLE');
      expect(await audits(w, 'NOTIFICATION_DELIVERY_RETRIED')).toHaveLength(2);
      const stats = (await w.admin.client.get(`${w.base}/stats`).expect(200)).body;
      expect(stats.deliveries).toEqual([{ channel: 'EMAIL', status: 'CANCELLED', count: 1 }]);
      expect(stats.events).toEqual({ PROCESSED: 1 });
    });

    it('rolls a change back when it cannot be audited', async () => {
      const { w, id } = await failed();
      const broken = () => vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      broken();
      await w.admin.client.post(`${w.base}/deliveries/${id}/retry`).send({}).expect(500);
      expect((await of(w, 'EMAIL'))[0].status).toBe('FAILED');
      broken();
      await rule(w, 'attendance.corrected', {}).expect(500);
      broken();
      await w.admin.client.put(`${w.base}/templates/attendance.absent/SMS`).send({ name: 'xx', subject: 's', body: 'b' }).expect(500);
      broken();
      await w.admin.client.post(`${w.base}/groups`).send({ name: 'Office' }).expect(500);
      expect([await prisma.notificationRule.count(), await prisma.notificationTemplate.count(), await prisma.notificationRecipientGroup.count()]).toEqual([1, 0, 0]);
    });

    it('allows each route only to its own permission, and never across schools', async () => {
      const { w, id } = await failed();
      const other = await world('Other School');
      const routes: [string, 'get' | 'put' | 'post' | 'patch' | 'delete', string, object?][] = [
        ['read', 'get', '/catalogue'], ['read', 'get', '/targets'], ['read', 'get', '/templates'],
        ['rules.manage', 'put', '/rules/attendance.absent', { enabled: false, channels: [], audiences: [] }],
        ['templates.manage', 'put', '/templates/attendance.absent/SMS', { name: 'xx', subject: 's', body: 'b' }],
        ['templates.manage', 'post', '/templates/attendance.absent/SMS/preview', { name: 'xx', subject: 's', body: 'b' }],
        ['config.manage', 'post', '/groups', { name: 'Office' }],
        ['config.manage', 'patch', `/groups/${randomUUID()}`, { name: 'Office' }],
        ['config.manage', 'delete', `/groups/${randomUUID()}`],
        ['history.read', 'get', '/activity'], ['history.read', 'get', '/stats'], ['history.read', 'get', `/deliveries/${id}`],
        ['retry', 'post', `/deliveries/${id}/retry`, {}], ['retry', 'post', `/deliveries/${id}/cancel`, {}],
      ];
      for (const [permission, method, path, body] of routes) {
        for (const key of NOTIFICATION) {
          const res = await w.narrow[key].client[method](`${w.base}${path}`).send(body);
          if (key === `school.notifications.${permission}`) expect(res.status, `${key} ${method} ${path}`).not.toBe(403);
          else expect(res.status, `${key} ${method} ${path}`).toBe(403);
        }
        await w.member.client[method](`${w.base}${path}`).send(body).expect(403);
        await other.admin.client[method](`${w.base}${path}`).send(body).expect(404);
      }
      await other.admin.client.get(`${other.base}/deliveries/${id}`).expect(404);
      await other.admin.client.post(`${other.base}/deliveries/${id}/retry`).send({}).expect(404);
      expect((await other.admin.client.get(`${other.base}/activity`).expect(200)).body.total).toBe(0);
    });
  });

  const skipped = async (w: World, channel: string) => (await of(w, channel)).map((d) => d.skipReason ?? d.status);
  const contactUrl = (w: World, id: string, kind = 'PERSON') => `${w.base}/contacts/${kind}/${id}`;
  const stop = (body: Record<string, unknown>, secret = SMS_SECRET) =>
    request(app.getHttpServer()).post('/webhooks/sms').set('Authorization', `Bearer ${secret}`).send(body);
  const tokenOf = (message: OutgoingMessage) => /token=([\w-]+)/.exec(message.body)![1];
  const post = (path: string) => request(app.getHttpServer()).post(path).set('Origin', ORIGIN);

  describe('contact preferences without accounts', () => {
    async function family() {
      const w = await world();
      const ama = await w.guardian('Ama', { email: 'ama@example.test', phone: '0241234567' });
      const yaw = await w.guardian('Yaw', { email: 'yaw@example.test', phone: '0207654321' });
      await rule(w, 'attendance.absent', { channels: ['EMAIL', 'SMS'] }).expect(200);
      return { w, ama, yaw };
    }
    const sentTo = () => ({ email: email.sent.map((m) => m.to as string).sort(), sms: sms.sent.map((m) => m.to as string).sort() });
    const clear = () => { email.sent = []; sms.sent = []; };

    it('lets an administrator record email and SMS separately, with who, when and how, and no rule or template undoes it', async () => {
      const { w, ama, yaw } = await family();
      const set = (body: Record<string, unknown>) => w.admin.client.put(contactUrl(w, ama.id)).send(body);
      expect((await set({ channel: 'EMAIL', allowed: false, note: 'Asked at the office' }).expect(200)).body.channels).toMatchObject({ EMAIL: { allowed: false, source: 'ADMINISTRATOR' }, SMS: { allowed: true } });
      await rule(w, 'attendance.absent', { channels: ['IN_APP', 'EMAIL', 'SMS'] }).expect(200);
      await w.admin.client.put(`${w.base}/templates/attendance.absent/EMAIL`).send({ name: 'New', subject: 's', body: 'b' }).expect(200);
      await absent(w);
      await work();
      expect(sentTo()).toEqual({ email: ['yaw@example.test'], sms: ['+233207654321', '+233241234567'] });
      expect((await of(w, 'EMAIL')).find((d) => d.notification.recipientRefId === ama.id)).toMatchObject({ status: 'SKIPPED', skipReason: 'OPTED_OUT' });
      const history = (await w.admin.client.get(`${contactUrl(w, ama.id)}/history`).expect(200)).body.items;
      expect(history).toMatchObject([{ channel: 'EMAIL', allowed: false, source: 'ADMINISTRATOR', actor: w.admin.user.fullName, note: 'Asked at the office' }]);
      // The school may lift what it recorded itself.
      await set({ channel: 'EMAIL', allowed: true }).expect(200);
      clear();
      await absent(w);
      await work();
      expect(sentTo().email).toEqual(['ama@example.test', 'yaw@example.test']);
      expect(await audits(w, 'NOTIFICATION_PREFERENCE_CHANGED')).toHaveLength(2);
      await expect(migrator.query('DELETE FROM notification_contact_preference_changes')).rejects.toThrow(/cannot be changed/);
      expect((await w.admin.client.get(`${w.base}/contacts`).query({ search: 'yaw' }).expect(200)).body.items).toMatchObject([{ id: yaw.id, roles: ['Guardian of Kofi Owusu'], channels: { EMAIL: { address: 'y***@example.test', allowed: true } } }]);
    });

    it('follows one guardian across their students, and leaves others alone even at a shared address', async () => {
      const { w, ama } = await family();
      const second = await prisma.person.create({ data: { schoolId: w.id, firstName: 'Efua', lastName: 'Owusu', email: 'efua@example.test' } });
      const sibling = await prisma.student.create({ data: { schoolId: w.id, personId: second.id, status: 'ACTIVE', admissionNumber: 'S-2', admissionKey: 's-2' } });
      await prisma.studentGuardian.create({ data: { schoolId: w.id, studentId: sibling.id, personId: ama.id, relationshipType: 'PARENT', startedOn: new Date('2026-01-01') } });
      // Another person with the same address as Ama.
      await w.guardian('Kwesi', { email: 'ama@example.test' });
      await w.admin.client.put(contactUrl(w, ama.id)).send({ channel: 'EMAIL', allowed: false }).expect(200);
      await rule(w, 'attendance.absent', { channels: ['EMAIL'], audiences: [{ type: 'GUARDIANS' }, { type: 'STUDENT' }] }).expect(200);
      for (const studentId of [w.studentId, sibling.id]) {
        await prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'attendance.absent', dedupeKey: studentId, studentId, vars: {} }]));
      }
      await work();
      expect(sentTo().email).toEqual(['ama@example.test', 'efua@example.test', 'yaw@example.test']); // Kwesi's copy, not Ama's
      const amas = (await of(w, 'EMAIL')).filter((d) => d.notification.recipientRefId === ama.id);
      expect(amas.map((d) => d.skipReason)).toEqual(['OPTED_OUT', 'OPTED_OUT']);
      // A student's own preference is theirs alone.
      await w.admin.client.put(contactUrl(w, second.id)).send({ channel: 'EMAIL', allowed: false }).expect(200);
      expect((await w.admin.client.get(`${w.base}/contacts`).query({ search: 'kwesi' }).expect(200)).body.items[0].channels.EMAIL.allowed).toBe(true);
    });

    it('unsubscribes only the recipient of the link, only on confirmation, and never back on', async () => {
      const { w, ama } = await family();
      await absent(w);
      await work();
      const message = email.sent.find((m) => m.to === 'ama@example.test')!;
      const token = tokenOf(message);
      expect(JSON.stringify((await migrator.query('SELECT * FROM notification_unsubscribe_links')).rows)).not.toContain(token);
      expect((await request(app.getHttpServer()).get(`/unsubscribe/${token}`).expect(200)).body).toEqual({ school: w.name, channel: 'EMAIL' });
      expect(await prisma.contactPreference.count()).toBe(0); // looking changes nothing
      await post('/unsubscribe').send({ token: 'x'.repeat(43) }).expect(404);
      await post('/unsubscribe').send({ token: 'short' }).expect(400);
      await request(app.getHttpServer()).post('/unsubscribe').send({ token }).expect(403); // a browser form elsewhere cannot post it
      await post('/unsubscribe').send({ token }).expect(200);
      await post('/unsubscribe').send({ token }).expect(200);
      expect(await prisma.contactPreferenceChange.count()).toBe(2); // the person and the address, once
      clear();
      await absent(w);
      await work();
      expect(sentTo()).toEqual({ email: ['yaw@example.test'], sms: ['+233207654321', '+233241234567'] });
      // The school cannot quietly turn it back on.
      const set = (body: Record<string, unknown>) => w.admin.client.put(contactUrl(w, ama.id)).send(body);
      await set({ channel: 'EMAIL', allowed: false }).expect(200);
      expect((await set({ channel: 'EMAIL', allowed: true }).expect(409)).body.code).toBe('CONSENT_REQUIRED');
      await set({ channel: 'EMAIL', allowed: true, confirmConsent: true }).expect(409); // needs a note too
      expect((await set({ channel: 'EMAIL', allowed: true, confirmConsent: true, note: 'Signed form' }).expect(200)).body.channels.EMAIL.allowed).toBe(true);
      // Mail providers post the one-click address without a browser origin.
      clear();
      await absent(w);
      await work();
      const again = email.sent.find((m) => m.to === 'ama@example.test')!;
      await request(app.getHttpServer()).post(new URL(again.unsubscribeUrl!).pathname.replace('/api', '') + new URL(again.unsubscribeUrl!).search).type('form').send('List-Unsubscribe=One-Click').expect(200);
      expect((await w.admin.client.get(`${w.base}/contacts`).query({ search: 'ama' }).expect(200)).body.items[0].channels.EMAIL).toMatchObject({ allowed: false, source: 'UNSUBSCRIBE_LINK' });
      await migrator.query(`UPDATE notification_unsubscribe_links SET expires_at = now() - interval '1 day'`);
      await post('/unsubscribe').send({ token }).expect(404);
    });

    it('applies STOP and START from an authenticated gateway to that number in every school', async () => {
      const { w } = await family();
      const other = await world('Other School');
      await other.guardian('Ama', { phone: '+233241234567' });
      await rule(other, 'attendance.absent', { channels: ['SMS'] }).expect(200);
      await stop({ from: '+233241234567', text: 'STOP' }, 'wrong-secret').expect(401);
      await request(app.getHttpServer()).post('/webhooks/sms').send({ from: '+233241234567', text: 'STOP' }).expect(401);
      await stop({ text: 'STOP' }).expect(400);
      expect((await stop({ from: '+233241234567', text: 'thanks' }).expect(200)).body).toEqual({ handled: false });
      await Promise.all([1, 2, 3].map(() => stop({ from: '233241234567', text: ' Stop. ', id: 'in-1' }).expect(200)));
      expect(await prisma.contactPreferenceChange.count()).toBe(1);
      await absent(w);
      await absent(other);
      await work();
      expect(sentTo().sms).toEqual(['+233207654321']);
      expect(await skipped(other, 'SMS')).toEqual(['OPTED_OUT']);
      const amaId = (await w.admin.client.get(`${w.base}/contacts`).query({ search: 'ama' }).expect(200)).body.items[0].id;
      expect((await w.admin.client.put(contactUrl(w, amaId)).send({ channel: 'SMS', allowed: true, confirmConsent: true, note: 'Please' }).expect(409)).body.code).toBe('SMS_REPLY_OPT_OUT');
      expect((await w.admin.client.get(`${contactUrl(w, amaId)}/history`).expect(200)).body.items).toMatchObject([{ source: 'SMS_REPLY', channel: 'SMS', allowed: false, actor: null }]);
      await stop({ from: '+233241234567', text: 'START', id: 'in-2' }).expect(200);
      clear();
      await absent(w);
      await work();
      expect(sentTo().sms).toContain('+233241234567');
    });

    it('keeps each route to its permission and school', async () => {
      const { w, ama } = await family();
      const other = await world('Other School');
      const routes: ['get' | 'put', string, object?][] = [['get', '/contacts'], ['get', `/contacts/PERSON/${ama.id}/history`], ['put', `/contacts/PERSON/${ama.id}`, { channel: 'EMAIL', allowed: false }]];
      for (const [method, path, body] of routes) {
        for (const key of NOTIFICATION) {
          const res = await w.narrow[key].client[method](`${w.base}${path}`).send(body);
          expect(res.status, `${key} ${path}`).toBe(key === 'school.notifications.preferences.manage' ? 200 : 403);
        }
        await w.member.client[method](`${w.base}${path}`).send(body).expect(403);
        await other.admin.client[method](`${w.base}${path}`).send(body).expect(404);
      }
      await other.admin.client.put(`${other.base}/contacts/PERSON/${ama.id}`).send({ channel: 'EMAIL', allowed: false }).expect(404);
      // Without the right to see students, a guardian's students are not named.
      const list = (await w.narrow['school.notifications.preferences.manage'].client.get(`${w.base}/contacts`).query({ search: 'ama' }).expect(200)).body.items;
      expect(list[0].roles).toEqual(['Guardian']);
    });

    it('stops later attempts when someone opts out while a message is on its way', async () => {
      const { w, ama } = await family();
      await rule(w, 'attendance.absent', { channels: ['EMAIL'], audiences: [{ type: 'GUARDIANS' }] }).expect(200);
      await absent(w);
      const original = email.send.bind(email);
      vi.spyOn(email, 'send').mockImplementation(async (message) => {
        await original(message);
        if (message.to === 'ama@example.test') await w.admin.client.put(contactUrl(w, ama.id)).send({ channel: 'EMAIL', allowed: false }).expect(200);
        return { ok: false, permanent: false, category: 'PROVIDER_UNAVAILABLE' };
      });
      await work();
      await due();
      await delivery.deliverDue();
      expect(email.sent.filter((m) => m.to === 'ama@example.test')).toHaveLength(1);
      expect((await of(w, 'EMAIL')).find((d) => d.notification.recipientRefId === ama.id)).toMatchObject({ status: 'SKIPPED', skipReason: 'OPTED_OUT', attempts: 2 });
    });
  });

  describe('eligibility at the time of sending', () => {
    /** A real class register in which the pupil can be marked absent, and a member who may read it. */
    async function classroom(scope = true) {
      const w = await world();
      const c = w.admin.client;
      const base = `/schools/${w.id}`;
      const year = (await c.post(`${base}/academic-years`).send({ name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
      await c.post(`${base}/academic-years/${year.id}/activate`).send({}).expect(200);
      const kind = (await c.post(`${base}/structure/kinds`).send({ name: 'Class' }).expect(201)).body;
      const unit = (await c.post(`${base}/structure/units`).send({ kindId: kind.id, name: 'Class A' }).expect(201)).body;
      const enrollment = (await c.post(`${base}/students/${w.studentId}/enrollments`).send({ academicYearId: year.id, unitId: unit.id, enrolledOn: '2026-09-01' }).expect(201)).body;
      const user = await fixtures.user({ email: `watcher${++counter}@example.test`, fullName: 'Watcher' });
      const membership = await fixtures.schoolMember(user.id, w.id, ['school.attendance.read', ...(scope ? ['school.attendance.scope.all'] : [])]);
      const watcher = { user, membership, client: as(app, await login(app, user.email)) };
      await w.guardian('Ama', { email: 'ama@example.test' });
      await rule(w, 'attendance.absent', { channels: ['IN_APP', 'EMAIL'], audiences: [{ type: 'GUARDIANS' }, { type: 'USERS', userIds: [user.id] }] }).expect(200);
      const register = (await c.post(`${base}/attendance/registers`).send({ academicYearId: year.id, unitId: unit.id, date: '2026-09-07' }).expect(201)).body;
      const view = (await c.get(`${base}/attendance/settings`).expect(200)).body;
      const mark = (name: string) => c.put(`${base}/attendance/registers/${register.id}/entries`).send({ entries: [{ enrollmentId: enrollment.id, statusId: view.statuses.find((s: { name: string }) => s.name === name).id }] }).expect(200);
      await mark('Absent');
      await drain();
      const emails = async () => Object.fromEntries((await of(w, 'EMAIL')).map((d) => [d.notification.recipientType, d.skipReason ?? d.status]));
      const send = async () => { await delivery.deliverDue(100); return emails(); };
      return { w, watcher, mark, send, year, unit };
    }
    const permissionsOf = (w: World, userId: string) => ({ schoolId: w.id, schoolRole: { assignments: { some: { membership: { userId } } } } });

    it('sends to those still eligible', async () => {
      const { send } = await classroom();
      expect(await send()).toEqual({ GUARDIAN: 'SENT', USER: 'SENT' });
    });

    it('sends nothing ordinary for a school suspended after queuing, but still the mandatory notice', async () => {
      const { w, send } = await classroom();
      const administrators = await prisma.schoolRole.create({ data: { schoolId: w.id, key: 'school_admin', name: 'School administrator' } });
      await prisma.schoolRoleAssignment.create({ data: { schoolId: w.id, membershipId: w.admin.membership.id, schoolRoleId: administrators.id } });
      await prisma.school.update({ where: { id: w.id }, data: { status: 'SUSPENDED', statusBeforeSuspension: 'APPROVED' } });
      expect(await send()).toEqual({ GUARDIAN: 'SCHOOL_SUSPENDED', USER: 'SCHOOL_SUSPENDED' });
      await prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'school.status_changed', dedupeKey: 'sus', vars: { school_status: 'suspended' } }]));
      await work();
      expect(email.sent.map((m) => m.to)).toEqual([w.admin.user.email]);
      expect(email.sent[0].body).not.toContain('unsubscribe');
    });

    it('drops a member whose membership, permission or account has gone, and a guardian no longer linked', async () => {
      for (const revoke of ['membership', 'permission', 'account'] as const) {
        await truncateAll(migrator);
        email.sent = [];
        const { w, watcher, send } = await classroom();
        if (revoke === 'membership') await prisma.schoolMembership.update({ where: { id: watcher.membership.id }, data: { status: 'SUSPENDED' } });
        if (revoke === 'permission') await prisma.schoolRolePermission.deleteMany({ where: permissionsOf(w, watcher.user.id) });
        if (revoke === 'account') await prisma.user.update({ where: { id: watcher.user.id }, data: { status: 'SUSPENDED' } });
        await prisma.studentGuardian.updateMany({ where: { schoolId: w.id }, data: { endedOn: new Date() } });
        expect(await send(), revoke).toEqual({ GUARDIAN: 'NOT_ELIGIBLE', USER: 'NOT_ELIGIBLE' });
        expect(email.sent).toEqual([]);
      }
    });

    it('honours preferences, rules and corrections made after queuing', async () => {
      const first = await classroom();
      await first.watcher.client.put('/me/notifications/preferences').send({ schoolId: first.w.id, preferences: [{ category: 'attendance', channel: 'EMAIL', enabled: false }] }).expect(200);
      await rule(first.w, 'attendance.absent', { channels: ['IN_APP'] }).expect(200);
      expect(await first.send()).toEqual({ GUARDIAN: 'RULE_CHANGED', USER: 'RULE_CHANGED' });
      await truncateAll(migrator);
      const second = await classroom();
      await second.watcher.client.put('/me/notifications/preferences').send({ schoolId: second.w.id, preferences: [{ category: 'attendance', channel: 'EMAIL', enabled: false }] }).expect(200);
      expect(await second.send()).toEqual({ GUARDIAN: 'SENT', USER: 'PREFERENCE_OFF' });
      await truncateAll(migrator);
      const third = await classroom();
      await third.mark('Present');
      expect(await third.send()).toEqual({ GUARDIAN: 'SUPERSEDED', USER: 'SUPERSEDED' });
      expect(await prisma.notification.count()).toBe(2); // the history stays
    });

    it('hides the content of an in-app notification while its record is out of reach, keeping the history', async () => {
      const { w, watcher } = await classroom();
      const list = async () => (await watcher.client.get('/me/notifications').expect(200)).body;
      const [item] = (await list()).items;
      expect(item).toMatchObject({ redacted: false, title: 'Absence recorded' });
      const one = () => watcher.client.get(`/me/notifications/${item.id}`);
      expect((await one().expect(200)).body.body).toContain('Kofi Owusu');
      await w.member.client.get(`/me/notifications/${item.id}`).expect(404);
      const removed = await prisma.schoolRolePermission.findMany({ where: permissionsOf(w, watcher.user.id) });
      await prisma.schoolRolePermission.deleteMany({ where: permissionsOf(w, watcher.user.id) });
      for (const body of [(await list()).items[0], (await one().expect(200)).body]) {
        expect(body).toMatchObject({ redacted: true, category: 'attendance', title: 'No longer available' });
        expect(JSON.stringify(body)).not.toMatch(/Kofi|Absence|Class A/);
      }
      expect((await list()).unread).toBe(1);
      expect(await prisma.notification.count({ where: { recipientUserId: watcher.user.id, body: { contains: 'Kofi' } } })).toBe(1);
      await prisma.schoolRolePermission.createMany({ data: removed });
      expect((await list()).items[0].redacted).toBe(false);
      await prisma.school.update({ where: { id: w.id }, data: { status: 'SUSPENDED', statusBeforeSuspension: 'APPROVED' } });
      expect((await one().expect(200)).body.redacted).toBe(true);
    });

    it('requires a teacher to still teach the class', async () => {
      const { w, watcher, year, unit, send } = await classroom(false);
      expect((await of(w, 'EMAIL')).map((d) => d.notification.recipientType)).toEqual(['GUARDIAN']); // not their class
      const staff = await prisma.staff.create({ data: { schoolId: w.id, firstName: 'T', lastName: 'T', staffType: 'TEACHING', status: 'ACTIVE', userId: watcher.user.id, accountLinkedAt: new Date() } });
      const assignment = await prisma.teachingAssignment.create({ data: { schoolId: w.id, staffId: staff.id, academicYearId: year.id, unitId: unit.id, startedOn: new Date('2026-09-01') } });
      await rule(w, 'attendance.absent', { channels: ['IN_APP', 'EMAIL'], audiences: [{ type: 'CLASS_TEACHERS' }] }).expect(200);
      await prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'attendance.absent', dedupeKey: 'taught', studentId: w.studentId, unitId: unit.id, vars: {} }]));
      await drain();
      expect((await watcher.client.get('/me/notifications').expect(200)).body.items[0].redacted).toBe(false);
      await prisma.teachingAssignment.update({ where: { id: assignment.id }, data: { endedOn: new Date('2026-09-02') } });
      expect((await watcher.client.get('/me/notifications').expect(200)).body.items[0].redacted).toBe(true);
      await send();
      expect(email.sent.map((m) => m.to)).not.toContain(watcher.user.email);
    });
  });
});
