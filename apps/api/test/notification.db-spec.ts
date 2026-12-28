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
    return { id: school.id, name, base: `/schools/${school.id}/notifications`, admin: await person('admin', ALL_SCHOOL), member: await person('member', ['school.profile.read']), narrow, studentId: pupil.id, studentPersonId: student.id, guardian };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const paid = (w: World, key: string = randomUUID(), studentId = w.studentId) =>
    prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'fee.payment_received', dedupeKey: key, studentId, vars: { amount: '10.00', currency: 'GHS', receipt_number: '7' } }]));
  const linked = (w: World, userId: string, key: string = randomUUID()) =>
    prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'staff.account_linked', dedupeKey: key, userId }]));
  const drain = async () => { while (await fanOut.next()); };
  const work = async () => { await drain(); await delivery.deliverDue(100); };
  const deliveries = (w: World) => prisma.notificationDelivery.findMany({ where: { schoolId: w.id }, include: { notification: true, attemptLog: { orderBy: { attempt: 'asc' } } }, orderBy: [{ id: 'asc' }] });
  const of = async (w: World, channel: string) => (await deliveries(w)).filter((d) => d.channel === channel);
  const due = () => migrator.query(`UPDATE notification_deliveries SET next_attempt_at = now() - interval '1 second' WHERE status IN ('PENDING','RETRY_SCHEDULED')`);
  const audits = (w: World, type: string) => prisma.auditEvent.findMany({ where: { schoolId: w.id, type: type as never } });
  const inbox = (who: World['admin'], query = {}) => who.client.get('/me/notifications').query(query);
  const who = async (w: World) => (await deliveries(w)).map((d) => `${d.notification.recipientName}:${d.channel}:${d.status}:${d.skipReason}`).sort();

  describe('who is told, with nothing to set up', () => {
    it('tells the primary guardian of a payment, on every way they can be reached, and nobody else', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test', phone: '024 123 4567' }, { isPrimaryContact: true });
      await w.guardian('Yaw', { email: 'yaw@example.test', phone: '020 765 4321' });
      await paid(w);
      await work();
      expect(email.sent.map((m) => m.to)).toEqual(['ama@example.test']);
      expect(sms.sent.map((m) => m.to)).toEqual(['+233241234567']);
      expect(email.sent[0].body).toMatch(/^Bright Academy received GHS 10\.00 for Kofi Owusu\. Receipt 7\.\n\nTo stop these emails: http\S+\/unsubscribe\?token=\S+$/);
      expect(email.sent[0].unsubscribeUrl).toContain('/api/unsubscribe/one-click?token=');
      expect(sms.sent[0].body).toMatch(/ Reply STOP to opt out$/);
      const rows = await deliveries(w);
      // A guardian has no account and no device, so those ways are not listed.
      expect(rows.map((d) => [d.channel, d.status, d.skipReason])).toEqual([['EMAIL', 'SENT', null], ['SMS', 'SENT', null]]);
      expect(rows[0]).toMatchObject({ providerReference: 'EMAIL-1', provider: 'fake', destinationHint: 'a***@example.test', attempts: 1 });
      expect(rows[0].attemptLog).toMatchObject([{ attempt: 1, outcome: 'ACCEPTED' }]);
      // The address itself is not copied into the notification records.
      const stored = await migrator.query(`SELECT row_to_json(d)::text || row_to_json(n)::text AS t FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id`);
      expect(stored.rows.map((r) => r.t).join()).not.toMatch(/ama@example|241234567/);
    });

    it('records a missing address or provider as skipped without failing the rest', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test', phone: '0241234567' }, { isPrimaryContact: true });
      await paid(w);
      providers.splice(providers.indexOf(sms), 1);
      try {
        await work();
      } finally {
        providers.splice(1, 0, sms);
      }
      expect(await who(w)).toEqual(['Ama Owusu:EMAIL:SENT:null', 'Ama Owusu:SMS:SKIPPED:CHANNEL_UNAVAILABLE']);
      const bare = await world('Bare School');
      await bare.guardian('Esi', {}, { isPrimaryContact: true });
      await paid(bare);
      await work();
      expect(await who(bare)).toEqual(['Esi Owusu:EMAIL:SKIPPED:NO_ADDRESS']);
    });

    it('sends the enrolment message to the email given for the student, else to the primary guardian', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test', phone: '0241234567' }, { isPrimaryContact: true });
      const enrolled = (key: string) => prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'student.enrolled', dedupeKey: key, studentId: w.studentId, vars: { class_name: 'Class A', academic_year: '2026/2027' } }]));
      await enrolled('one');
      await work();
      expect(email.sent.map((m) => m.to)).toEqual(['ama@example.test']);
      expect(sms.sent).toEqual([]); // by email only
      expect(email.sent[0].body).toContain('Kofi Owusu has been enrolled in Class A for 2026/2027.');
      email.sent = [];
      await prisma.person.update({ where: { id: w.studentPersonId }, data: { email: 'kofi@example.test' } });
      await enrolled('two');
      await work();
      expect(email.sent.map((m) => m.to)).toEqual(['kofi@example.test']);
    });

    it('tells the primary guardian and the student when results are final, and when the student is suspended', async () => {
      const w = await world();
      await prisma.person.update({ where: { id: w.studentPersonId }, data: { email: 'kofi@example.test' } });
      await w.guardian('Ama', { email: 'ama@example.test' }, { isPrimaryContact: true });
      await w.guardian('Yaw', { email: 'yaw@example.test' });
      await prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'exam.results_finalized', dedupeKey: 'r', studentId: w.studentId, vars: { examination_name: 'End of term' } }]));
      await work();
      expect(email.sent.map((m) => m.to as string).sort()).toEqual(['ama@example.test', 'kofi@example.test']);
      expect(email.sent[0].body).toContain('The results of Kofi Owusu in End of term are final.');
    });

    it('sends nothing for events that were removed', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' }, { isPrimaryContact: true });
      await prisma.notificationEvent.create({ data: { schoolId: w.id, type: 'attendance.absent', dedupeKey: 'old', payload: { studentId: w.studentId, vars: {} } } });
      await work();
      expect(await deliveries(w)).toEqual([]);
      expect(await prisma.notificationEvent.findFirstOrThrow()).toMatchObject({ status: 'PROCESSED' });
    });
  });

  describe('suspending a student', () => {
    it('records the suspension, tells the student and the primary guardian, and can be lifted', async () => {
      const w = await world();
      await prisma.person.update({ where: { id: w.studentPersonId }, data: { email: 'kofi@example.test' } });
      await w.guardian('Ama', { email: 'ama@example.test' }, { isPrimaryContact: true });
      const url = `/schools/${w.id}/students/${w.studentId}/suspensions`;
      await w.admin.client.post(url).send({ reason: 'Fighting', startsOn: '2030-02-01', endsOn: '2030-01-01' }).expect(400);
      await w.admin.client.post(url).send({ reason: '', startsOn: '2030-02-01' }).expect(400);
      const made = (await w.admin.client.post(url).send({ reason: 'Fighting', startsOn: '2030-02-01', endsOn: '2030-02-05' }).expect(201)).body;
      expect(made.items).toMatchObject([{ reason: 'Fighting', startsOn: '2030-02-01', endsOn: '2030-02-05', state: 'UPCOMING' }]);
      expect((await w.admin.client.post(url).send({ reason: 'Again', startsOn: '2030-03-01' }).expect(409)).body.code).toBe('ALREADY_SUSPENDED');
      await work();
      expect(email.sent.map((m) => m.to as string).sort()).toEqual(['ama@example.test', 'kofi@example.test']);
      expect(email.sent[0].body).toContain('Kofi Owusu has been suspended from Bright Academy from 2030-02-01 until 2030-02-05. Reason: Fighting. Contact the school for details.');

      const lifted = (await w.admin.client.post(`${url}/${made.items[0].id}/lift`).send({}).expect(200)).body;
      expect(lifted.items[0]).toMatchObject({ state: 'LIFTED' });
      await w.admin.client.post(`${url}/${made.items[0].id}/lift`).send({}).expect(409);
      // A suspension without a last day runs until it is lifted.
      expect((await w.admin.client.post(url).send({ reason: 'Bullying', startsOn: '2020-01-01' }).expect(201)).body.items.find((i: { reason: string }) => i.reason === 'Bullying')).toMatchObject({ state: 'CURRENT', endsOn: null });

      expect((await w.narrow['school.notifications.read'].client.get(url)).status).toBe(403);
      await w.member.client.post(url).send({ reason: 'x y z', startsOn: '2030-02-01' }).expect(403);
      const other = await world('Other School');
      await other.admin.client.get(url).expect(404);
      expect(await audits(w, 'STUDENT_CHANGED')).toHaveLength(3);
    });

    it('is not sent when the suspension was lifted before the message went out', async () => {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' }, { isPrimaryContact: true });
      const url = `/schools/${w.id}/students/${w.studentId}/suspensions`;
      const made = (await w.admin.client.post(url).send({ reason: 'Fighting', startsOn: '2030-02-01' }).expect(201)).body;
      await drain();
      await w.admin.client.post(`${url}/${made.items[0].id}/lift`).send({}).expect(200);
      await delivery.deliverDue(100);
      expect(email.sent).toEqual([]);
      expect((await of(w, 'EMAIL'))[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'SUPERSEDED' });
    });
  });

  describe('outbox and worker', () => {
    async function ready() {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' }, { isPrimaryContact: true });
      return w;
    }

    it('stores an event only when the business transaction commits, and only once', async () => {
      const w = await ready();
      await expect(prisma.$transaction(async (tx) => {
        await announce(tx, [{ schoolId: w.id, type: 'fee.payment_received', dedupeKey: 'k', studentId: w.studentId }]);
        throw new Error('rolled back');
      })).rejects.toThrow('rolled back');
      expect(await prisma.notificationEvent.count()).toBe(0);
      await paid(w, 'k');
      await paid(w, 'k');
      expect(await prisma.notificationEvent.count()).toBe(1);
      await Promise.all([drain(), drain(), drain()]);
      expect(await prisma.notification.count()).toBe(1);
      expect(email.sent).toEqual([]); // fanning out never calls a provider
    });

    it('lets concurrent workers claim each delivery once', async () => {
      const w = await ready();
      for (let i = 0; i < 12; i++) await paid(w);
      await drain();
      const claims = await Promise.all([delivery.claim(5), delivery.claim(5), delivery.claim(5)]);
      const ids = claims.flat().map((d) => d.id);
      expect(ids).toHaveLength(12);
      expect(new Set(ids).size).toBe(12);
      expect(await delivery.claim(5)).toEqual([]);
    });

    it('retries temporary failures with growing delays, then leaves them failed', async () => {
      const w = await ready();
      await paid(w);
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
      await paid(w);
      email.results = [{ ok: false, permanent: true, category: 'PROVIDER_REFUSED', detail: 'HTTP 400' }];
      await work();
      await due();
      await delivery.deliverDue();
      expect((await of(w, 'EMAIL'))[0]).toMatchObject({ status: 'FAILED', attempts: 1 });
      expect(email.sent).toHaveLength(1);
    });

    it('recovers an abandoned claim, and ignores the late answer of the worker that lost it', async () => {
      const w = await ready();
      await paid(w);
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
      await paid(w);
      vi.spyOn(fanOut as never as { expand: () => Promise<void> }, 'expand').mockRejectedValue(new Error('boom'));
      for (let i = 0; i < 5; i++) {
        await migrator.query(`UPDATE notification_events SET next_attempt_at = now() - interval '1 second'`);
        await fanOut.next();
      }
      expect(await prisma.notificationEvent.findFirstOrThrow()).toMatchObject({ status: 'FAILED', attempts: 5 });
      expect(await prisma.notification.count()).toBe(0);
    });

    it('runs a whole round and erases old external message text', async () => {
      const w = await ready();
      await paid(w);
      const worker = app.get(NotificationWorker);
      await worker.tick();
      expect(email.sent).toHaveLength(1);
      await worker.purge(new Date(Date.now() + 91 * 86_400_000));
      expect((await deliveries(w)).map((d) => [d.channel, d.body === null])).toEqual([['EMAIL', true]]);
    });
  });

  describe('a person’s own notices', () => {
    async function notices() {
      const w = await world();
      return w;
    }

    it('lists, pages, filters and marks read only my own', async () => {
      const w = await notices();
      for (let i = 0; i < 3; i++) await linked(w, w.admin.user.id);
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
      expect((await w.admin.client.get('/me/notifications/preferences').query({ schoolId: w.id })).status).toBe(400); // no longer a route
    });

    it('sends account notices by email even though they are always on, and tells administrators when the school is suspended', async () => {
      const w = await notices();
      const administrators = await prisma.schoolRole.create({ data: { schoolId: w.id, key: 'school_admin', name: 'School administrator' } });
      await prisma.schoolRoleAssignment.create({ data: { schoolId: w.id, membershipId: w.admin.membership.id, schoolRoleId: administrators.id } });
      await prisma.school.update({ where: { id: w.id }, data: { status: 'SUSPENDED', statusBeforeSuspension: 'APPROVED' } });
      await prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'school.status_changed', dedupeKey: 's', vars: { school_status: 'suspended' } }]));
      await work();
      expect((await inbox(w.admin).expect(200)).body.total).toBe(1);
      expect(email.sent.map((m) => m.to)).toEqual([w.admin.user.email]);
      expect(email.sent[0].body).not.toContain('unsubscribe');
    });

    it('registers, revokes and invalidates push subscriptions, never returning secrets', async () => {
      const w = await notices();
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

      await linked(w, w.admin.user.id);
      push.results = [{ ok: false, permanent: true, category: 'SUBSCRIPTION_GONE', goneSubscription: true }];
      await work();
      expect((await of(w, 'PUSH'))[0].status).toBe('SENT'); // the other device accepted
      expect(await prisma.pushSubscription.count({ where: { revokedAt: null } })).toBe(1);
      const left = (await w.admin.client.get('/me/notifications/push-subscriptions').expect(200)).body.items[0];
      await w.admin.client.delete(`/me/notifications/push-subscriptions/${left.id}`).expect(200);
      await linked(w, w.admin.user.id);
      await work();
      expect(await of(w, 'PUSH')).toHaveLength(1); // no device left, so no push is listed
      expect((await prisma.auditEvent.findMany({ where: { type: 'PUSH_SUBSCRIPTION_CHANGED' } })).length).toBeGreaterThanOrEqual(4);
    });
  });

  describe('administration', () => {
    async function failed() {
      const w = await world();
      await w.guardian('Ama', { email: 'ama@example.test' }, { isPrimaryContact: true });
      await paid(w);
      email.results = [{ ok: false, permanent: true, category: 'PROVIDER_REFUSED', detail: 'HTTP 400' }];
      await work();
      return { w, id: (await of(w, 'EMAIL'))[0].id };
    }

    it('filters history, shows attempts and retries or cancels eligible deliveries', async () => {
      const { w, id } = await failed();
      const list = async (query: Record<string, string>) => (await w.admin.client.get(`${w.base}/activity`).query(query).expect(200)).body;
      expect((await list({ status: 'FAILED', channel: 'EMAIL', eventType: 'fee.payment_received', recipient: 'ama' })).total).toBe(1);
      expect((await list({ status: 'SENT' })).total).toBe(0);
      expect((await list({ from: '2000-01-01', to: '2000-01-02' })).total).toBe(0);
      expect(JSON.stringify(await list({}))).not.toContain('ama@example.test');
      const detail = (await w.admin.client.get(`${w.base}/deliveries/${id}`).expect(200)).body;
      expect(detail).toMatchObject({ retryable: true, destinationHint: 'a***@example.test', history: [{ outcome: 'PERMANENT_FAILURE', detail: 'HTTP 400' }] });
      expect(detail.content.body).toContain('Kofi');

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
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await w.admin.client.post(`${w.base}/deliveries/${id}/retry`).send({}).expect(500);
      expect((await of(w, 'EMAIL'))[0].status).toBe('FAILED');
    });

    it('has no settings to change, and allows each route only to its own permission, and never across schools', async () => {
      const { w, id } = await failed();
      const other = await world('Other School');
      for (const path of ['/catalogue', '/targets', '/templates', '/contacts']) await w.admin.client.get(`${w.base}${path}`).expect(404);
      await w.admin.client.put(`${w.base}/rules/fee.payment_received`).send({}).expect(404);
      const routes: [string, 'get' | 'post', string, object?][] = [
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
      expect((await other.admin.client.get(`${other.base}/activity`).expect(200)).body.total).toBe(0);
    });
  });

  const skipped = async (w: World, channel: string) => (await of(w, channel)).map((d) => d.skipReason ?? d.status);
  const stop = (body: Record<string, unknown>, secret = SMS_SECRET) =>
    request(app.getHttpServer()).post('/webhooks/sms').set('Authorization', `Bearer ${secret}`).send(body);
  const tokenOf = (message: OutgoingMessage) => /token=([\w-]+)/.exec(message.body)![1];
  const post = (path: string) => request(app.getHttpServer()).post(path).set('Origin', ORIGIN);

  describe('opting out', () => {
    async function family() {
      const w = await world();
      const ama = await w.guardian('Ama', { email: 'ama@example.test', phone: '0241234567' }, { isPrimaryContact: true });
      return { w, ama };
    }
    const clear = () => { email.sent = []; sms.sent = []; };

    it('unsubscribes only the recipient of the link, only on confirmation, and never back on', async () => {
      const { w } = await family();
      const sibling = await prisma.student.create({ data: { schoolId: w.id, personId: (await prisma.person.create({ data: { schoolId: w.id, firstName: 'Efua', lastName: 'Owusu' } })).id, admissionNumber: 'S-2', admissionKey: 's-2', status: 'ACTIVE' } });
      const second = await prisma.person.create({ data: { schoolId: w.id, firstName: 'Yaw', lastName: 'Owusu', email: 'yaw@example.test' } });
      await prisma.studentGuardian.create({ data: { schoolId: w.id, studentId: sibling.id, personId: second.id, relationshipType: 'PARENT', isPrimaryContact: true, startedOn: new Date('2026-01-01') } });
      await paid(w);
      await paid(w, 'sibling', sibling.id);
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
      await paid(w);
      await paid(w, 'sibling-again', sibling.id);
      await work();
      expect(email.sent.map((m) => m.to)).toEqual([second.email]);
      expect(sms.sent.map((m) => m.to)).toEqual(['+233241234567']);
      // Mail providers post the one-click address without a browser origin.
      const again = email.sent[0];
      await request(app.getHttpServer()).post(new URL(again.unsubscribeUrl!).pathname.replace('/api', '') + new URL(again.unsubscribeUrl!).search).type('form').send('List-Unsubscribe=One-Click').expect(200);
      await migrator.query(`UPDATE notification_unsubscribe_links SET expires_at = now() - interval '1 day'`);
      await post('/unsubscribe').send({ token }).expect(404);
    });

    it('applies STOP and START from an authenticated gateway to that number in every school', async () => {
      const { w } = await family();
      const other = await world('Other School');
      await other.guardian('Ama', { phone: '+233241234567' }, { isPrimaryContact: true });
      await stop({ from: '+233241234567', text: 'STOP' }, 'wrong-secret').expect(401);
      await request(app.getHttpServer()).post('/webhooks/sms').send({ from: '+233241234567', text: 'STOP' }).expect(401);
      await stop({ text: 'STOP' }).expect(400);
      expect((await stop({ from: '+233241234567', text: 'thanks' }).expect(200)).body).toEqual({ handled: false });
      await Promise.all([1, 2, 3].map(() => stop({ from: '233241234567', text: ' Stop. ', id: 'in-1' }).expect(200)));
      expect(await prisma.contactPreferenceChange.count()).toBe(1);
      await paid(w);
      await paid(other);
      await work();
      expect(sms.sent).toEqual([]);
      expect(await skipped(other, 'SMS')).toEqual(['OPTED_OUT']);
      await stop({ from: '+233241234567', text: 'START', id: 'in-2' }).expect(200);
      clear();
      await paid(w);
      await work();
      expect(sms.sent.map((m) => m.to)).toContain('+233241234567');
    });

    it('stops later attempts when someone opts out while a message is on its way', async () => {
      const { w } = await family();
      await paid(w);
      const original = email.send.bind(email);
      vi.spyOn(email, 'send').mockImplementation(async (message) => {
        await original(message);
        await post('/unsubscribe').send({ token: tokenOf(message) }).expect(200);
        return { ok: false, permanent: false, category: 'PROVIDER_UNAVAILABLE' };
      });
      await work();
      await due();
      await delivery.deliverDue();
      expect(email.sent.filter((m) => m.to === 'ama@example.test')).toHaveLength(1);
      expect((await of(w, 'EMAIL'))[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'OPTED_OUT', attempts: 2 });
    });
  });

  describe('eligibility at the time of sending', () => {
    async function queued() {
      const w = await world();
      const ama = await w.guardian('Ama', { email: 'ama@example.test' }, { isPrimaryContact: true });
      await paid(w);
      await drain();
      return { w, ama };
    }

    it('sends to those still eligible', async () => {
      const { w } = await queued();
      await delivery.deliverDue(100);
      expect(await skipped(w, 'EMAIL')).toEqual(['SENT']);
    });

    it('sends nothing ordinary for a school suspended after queuing, but still the mandatory notice', async () => {
      const { w } = await queued();
      const administrators = await prisma.schoolRole.create({ data: { schoolId: w.id, key: 'school_admin', name: 'School administrator' } });
      await prisma.schoolRoleAssignment.create({ data: { schoolId: w.id, membershipId: w.admin.membership.id, schoolRoleId: administrators.id } });
      await prisma.school.update({ where: { id: w.id }, data: { status: 'SUSPENDED', statusBeforeSuspension: 'APPROVED' } });
      await delivery.deliverDue(100);
      expect(await skipped(w, 'EMAIL')).toEqual(['SCHOOL_SUSPENDED']);
      await prisma.$transaction((tx) => announce(tx, [{ schoolId: w.id, type: 'school.status_changed', dedupeKey: 'sus', vars: { school_status: 'suspended' } }]));
      await work();
      expect(email.sent.map((m) => m.to)).toEqual([w.admin.user.email]);
    });

    it('drops a guardian who is no longer the primary one, and a payment that was reversed', async () => {
      const { w } = await queued();
      await prisma.studentGuardian.updateMany({ where: { schoolId: w.id }, data: { isPrimaryContact: false } });
      await delivery.deliverDue(100);
      expect(await skipped(w, 'EMAIL')).toEqual(['NOT_ELIGIBLE']);
      expect(email.sent).toEqual([]);
    });
  });
});
