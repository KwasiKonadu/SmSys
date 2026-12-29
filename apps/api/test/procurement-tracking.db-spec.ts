import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { DeliveryService } from '../src/notifications/delivery.service.js';
import { FanOutService } from '../src/notifications/fanout.service.js';
import { CHANNEL_PROVIDERS, type ChannelProvider, type OutgoingMessage, type SendResult } from '../src/notifications/providers.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

const P = 'school.procurement.';
const CREATE = `${P}requests.create`;
const READ_OWN = `${P}requests.read_own`;
const READ_ALL = `${P}requests.read`;
const APPROVE = `${P}requests.approve`;
const REJECT = `${P}requests.reject`;
const HISTORY = 'school.notifications.history.read';

interface Entry { at: string; by: string; action: string; level: number | null; levelName: string | null; note: string | null; item: string | null; workflowVersion: number | null }
interface Body {
  id: string; reference: string; status: string; updatedAt: string; createdAt: string; lastActivityAt: string; completedAt: string | null; submittedAt: string | null; blocked: boolean;
  approval: { level: number; levels: number; levelName: string } | null; workflowVersion: number | null;
  steps: { name: string; decision: { decision: string } | null }[]; lines: { description: string; estimatedTotal: string | null }[];
  history: Entry[]; cancellation: { by: string; reason: string | null } | null;
}
interface Note { id: string; title: string; body: string; link: string | null; redacted: boolean; readAt: string | null }

describe('Procurement tracking, history and notifications', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let fanOut: FanOutService;
  let delivery: DeliveryService;
  let d: ReturnType<typeof dataWorld>;
  const sent: (OutgoingMessage & { to: string })[] = [];
  let answers: SendResult[] = [];
  const email: ChannelProvider = {
    channel: 'EMAIL',
    name: 'fake',
    send: (message) => {
      sent.push(message as OutgoingMessage & { to: string });
      return Promise.resolve(answers.shift() ?? { ok: true });
    },
  };

  beforeAll(async () => {
    app = await createTestApp({}, [], (b) => b.overrideProvider(CHANNEL_PROVIDERS).useValue([email]));
    prisma = app.get(PrismaService);
    fanOut = app.get(FanOutService);
    delivery = app.get(DeliveryService);
    migrator = await connectMigrator();
    d = dataWorld(app);
  });
  beforeEach(async () => {
    await truncateAll(migrator);
    sent.length = 0;
    answers = [];
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  const drain = async () => {
    while (await fanOut.next());
  };

  async function world(name = 'Bright Academy') {
    const school = await d.world(name);
    const base = `${school.base}/procurement`;
    const admin = school.admin.client;
    async function member(permissions: string[], staff?: string) {
      const made = await d.member(school.id, permissions);
      if (staff) {
        const [firstName, lastName] = staff.split(' ');
        await prisma.staff.create({ data: { schoolId: school.id, firstName, lastName, userId: made.user.id } });
      }
      return made;
    }
    await prisma.schoolRolePermission.deleteMany({ where: { schoolId: school.id, permission: { in: [APPROVE, REJECT] } } });
    const requester = await member([CREATE, READ_OWN], 'Ama Mensah');
    const approver = await member([APPROVE]);
    const rejecter = await member([REJECT]);

    const configure = async (...names: string[]) => {
      const current = (await admin.get(`${base}/approval-workflow`).expect(200)).body as { draft: { id: string } | null };
      const draft = (await admin.put(`${base}/approval-workflow/draft`).send({ levels: names.map((n) => ({ name: n })), basedOn: current.draft?.id ?? null }).expect(200)).body.draft as { id: string };
      await admin.post(`${base}/approval-workflow/draft/activate`).send({ versionId: draft.id }).expect(200);
    };
    const c = requester.client;
    const read = async (id: string, as = c) => (await as.get(`${base}/requests/${id}`).expect(200)).body as Body;
    const draft = async (extra: object = {}, item = 'Kettle', as = c) => {
      const r = (await as.post(`${base}/requests`).send({ reason: 'Term supplies', ...extra }).expect(201)).body as Body;
      return (await as.post(`${base}/requests/${r.id}/lines`).send({ description: item, unit: 'each', quantity: '2', estimatedUnitCost: '10', expectedUpdatedAt: r.updatedAt }).expect(201)).body as Body;
    };
    const submit = async (r: Body, as = c) => (await as.post(`${base}/requests/${r.id}/submit`).send({ expectedUpdatedAt: r.updatedAt }).expect(200)).body as Body;
    const submitted = async (extra: object = {}, item?: string) => submit(await draft(extra, item));
    const approve = (r: { id: string }, level: number, comment?: string) => approver.client.post(`${base}/requests/${r.id}/approve`).send({ level, comment });
    const reject = (r: { id: string }, level: number, comment: string) => rejecter.client.post(`${base}/requests/${r.id}/reject`).send({ level, comment });
    const cancel = async (r: { id: string }, reason?: string) => c.post(`${base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: (await read(r.id)).updatedAt, reason });
    const revoke = (membershipId: string, permission: string) =>
      prisma.schoolRolePermission.deleteMany({ where: { permission, schoolRole: { assignments: { some: { membershipId } } } } });
    const inbox = async (who: { client: typeof c }, query = '') => (await who.client.get(`/me/notifications${query}`).expect(200)).body as { items: Note[]; unread: number; total: number };
    const list = async (query: string, path = 'school-requests', as = approver.client) =>
      (await as.get(`${base}/${path}?${query}`).expect(200)).body as { items: (Body & { reference: string })[]; total: number };
    const refs = async (query: string, path?: string, as?: typeof c) => (await list(query, path, as)).items.map((i) => i.reference);
    return { ...school, base, admin, member, requester, approver, rejecter, c, configure, read, draft, submit, submitted, approve, reject, cancel, revoke, inbox, list, refs };
  }

  describe('history', () => {
    it('tells the whole life of a request in order, with who, when, at which level and what was said', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const r = await w.submitted({}, 'Kettle');
      await w.approve(r, 1, 'Within budget').expect(200);
      await w.reject(r, 2, 'Not this term').expect(200);
      const seen = await w.read(r.id);
      expect(seen.history.map((h) => [h.action, h.level, h.levelName, h.note, h.item])).toEqual([
        ['created', null, null, null, null],
        ['line_added', null, null, null, 'Kettle'],
        ['submitted', null, null, null, null],
        ['approved', 1, 'Bursar', 'Within budget', null],
        ['rejected', 2, 'Head', 'Not this term', null],
      ]);
      expect(seen.history.map((h) => h.by)).toEqual([...Array(3).fill(w.requester.user.fullName), w.approver.user.fullName, w.rejecter.user.fullName]);
      const times = seen.history.map((h) => Date.parse(h.at));
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(seen).toMatchObject({ status: 'REJECTED', blocked: false, approval: { level: 2, levels: 2 } });
      expect(seen.completedAt).not.toBeNull();
      expect(seen.lastActivityAt).toBe(seen.updatedAt);
      // Refused attempts left nothing behind.
      await w.approve(r, 2).expect(409);
      expect((await w.read(r.id)).history).toHaveLength(5);
    });

    it('records a cancellation with its reason, and keeps everything that came before', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const r = await w.submitted();
      await w.approve(r, 1).expect(200);
      expect((await w.cancel(r, 'Too soon')).status).toBe(409);
      expect((await w.read(r.id)).status).toBe('SUBMITTED');
      await w.revoke(w.approver.membership.id, APPROVE);
      expect((await w.cancel(r, 'Nobody can approve it')).status).toBe(200);
      const seen = await w.read(r.id);
      expect(seen.cancellation).toMatchObject({ by: w.requester.user.fullName, reason: 'Nobody can approve it' });
      expect(seen.history.map((h) => h.action)).toEqual(['created', 'line_added', 'submitted', 'approved', 'cancelled']);
      expect(seen.steps[0].decision).toMatchObject({ decision: 'APPROVED' });
      expect(seen.completedAt).not.toBeNull();
    });

    it('keeps the workflow each request was submitted under', async () => {
      const w = await world();
      await w.configure('Old level');
      const old = await w.submitted();
      await w.configure('New first', 'New second');
      const fresh = await w.submitted();
      const was = await w.read(old.id);
      expect([was.workflowVersion, was.steps.map((s) => s.name), was.history.find((h) => h.action === 'submitted')!.workflowVersion]).toEqual([1, ['Old level'], 1]);
      expect((await w.read(fresh.id)).steps.map((s) => s.name)).toEqual(['New first', 'New second']);
    });

    it('cannot be altered or removed by the application', async () => {
      const w = await world();
      await w.configure('Head');
      const r = await w.submitted();
      await w.approve(r, 1).expect(200);
      const where = { schoolId: w.id, type: 'PROCUREMENT_REQUEST_DECIDED' as const };
      await expect(prisma.auditEvent.updateMany({ where, data: { metadata: {} } })).rejects.toThrow(/permission denied/);
      await expect(prisma.auditEvent.deleteMany({ where })).rejects.toThrow(/permission denied/);
      await expect(prisma.procurementDecision.updateMany({ where: { requestId: r.id }, data: { comment: 'Rewritten' } })).rejects.toThrow();
      await expect(prisma.procurementDecision.deleteMany({ where: { requestId: r.id } })).rejects.toThrow();
    });

    it('is seen only by those who may see the request, in their own school', async () => {
      const [mine, theirs] = [await world('Mine'), await world('Theirs')];
      await mine.configure('Head');
      const r = await mine.submitted();
      for (const viewer of [await mine.member([READ_ALL]), mine.approver, mine.rejecter]) expect((await mine.read(r.id, viewer.client)).history.length).toBeGreaterThan(0);
      const colleague = await mine.member([CREATE, READ_OWN], 'Kofi Boateng');
      await colleague.client.get(`${mine.base}/requests/${r.id}`).expect(404);
      await theirs.approver.client.get(`${mine.base}/requests/${r.id}`).expect(404);
      await theirs.approver.client.get(`${theirs.base}/requests/${r.id}`).expect(404);
      // What was sent: needs leave to watch messages and to see the request.
      await mine.approver.client.get(`${mine.base}/requests/${r.id}/notifications`).expect(403);
      const watcher = await mine.member([HISTORY]);
      await watcher.client.get(`${mine.base}/requests/${r.id}/notifications`).expect(404);
      await drain();
      const list = (await mine.admin.get(`${mine.base}/requests/${r.id}/notifications`).expect(200)).body.items as { recipient: string; event: string; channels: { channel: string }[] }[];
      expect(list.map((n) => n.recipient).sort((a, b) => a.localeCompare(b))).toEqual([mine.approver.user.fullName, mine.rejecter.user.fullName].sort((a, b) => a.localeCompare(b)));
      expect(list[0]).not.toHaveProperty('body');
      // Nor does the delivery log show the words to someone who cannot read requests.
      const row = await prisma.notificationDelivery.findFirstOrThrow({ where: { schoolId: mine.id, channel: 'EMAIL' } });
      expect((await watcher.client.get(`${mine.base.replace('/procurement', '')}/notifications/deliveries/${row.id}`).expect(200)).body.content).toBeNull();
      expect((await mine.admin.get(`${mine.base.replace('/procurement', '')}/notifications/deliveries/${row.id}`).expect(200)).body.content).not.toBeNull();
    });
  });

  describe('lists', () => {
    it('search, filter, sort and page in the database', async () => {
      const w = await world();
      await w.configure('Head');
      const first = await w.submitted({ reason: 'Science', priority: 'URGENT' }, 'Microscope');
      await w.submitted({ reason: 'Sports' }, 'Football');
      await w.draft({ reason: 'Office' }, 'Stapler');
      await w.approve(first, 1).expect(200);

      for (const path of ['requests', 'school-requests']) {
        const as = path === 'requests' ? w.c : w.approver.client;
        const refs = (query: string) => w.refs(query, path, as);
        expect(await refs('search=micro')).toEqual(['PR-0001']);
        expect(await refs('search=PR-0002')).toEqual(['PR-0002']);
        expect(await refs('status=APPROVED')).toEqual(['PR-0001']);
        expect(await refs('status=DRAFT')).toEqual(['PR-0003']);
        expect(await refs('priority=URGENT')).toEqual(['PR-0001']);
        expect(await refs('sort=created&order=asc')).toEqual(['PR-0001', 'PR-0002', 'PR-0003']);
        // The approval was the last thing to happen.
        expect(await refs('sort=activity')).toEqual(['PR-0001', 'PR-0003', 'PR-0002']);
        expect(await w.list('pageSize=2&page=2&sort=created&order=asc', path, as)).toMatchObject({ total: 3, items: [{ reference: 'PR-0003' }] });
      }
      // Only those who see everyone's can search by who asked.
      expect(await w.refs('search=ama mensah')).toHaveLength(3);
      expect(await w.refs('search=ama mensah', 'requests', w.c)).toEqual([]);

      await prisma.schoolProfile.update({ where: { schoolId: w.id }, data: { timeZone: 'Pacific/Auckland' } });
      const moved = await prisma.procurementRequest.findFirstOrThrow({ where: { schoolId: w.id, number: 2 } });
      // The day is the school's, which here is half a day ahead of the server's.
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(moved.createdAt);
      expect(await w.refs(`createdFrom=${day}&createdTo=${day}`)).toContain('PR-0002');
      expect(await w.refs('createdTo=2000-01-01')).toEqual([]);
      for (const bad of ['createdFrom=yesterday', 'sort=price', 'status=LOST', 'pageSize=500']) await w.approver.client.get(`${w.base}/school-requests?${bad}`).expect(400);
    });

    it('finds the blocked ones without giving them a status of their own', async () => {
      const w = await world();
      await w.configure('Head');
      const both = await w.member([CREATE, READ_OWN, APPROVE], 'Efua Owusu');
      const theirs = await w.submit(await w.draft({}, 'Kettle', both.client), both.client);
      await w.submitted();
      expect(await w.refs('status=BLOCKED', 'school-requests', w.rejecter.client)).toEqual([]);

      // Only the requester of the first can approve now: theirs is stuck and the other is not.
      await w.revoke(w.approver.membership.id, APPROVE);
      expect(await w.refs('status=BLOCKED', 'school-requests', w.rejecter.client)).toEqual([theirs.reference]);
      const all = await w.list('status=SUBMITTED', 'school-requests', w.rejecter.client);
      expect(all.items.map((i) => [i.reference, i.status, i.blocked])).toEqual([[theirs.reference, 'SUBMITTED', true], ['PR-0002', 'SUBMITTED', false]]);

      await w.revoke(both.membership.id, APPROVE);
      expect(await w.refs('status=BLOCKED', 'school-requests', w.rejecter.client)).toHaveLength(2);
      expect(await w.refs('status=BLOCKED', 'requests', w.c)).toEqual(['PR-0002']);
    });

    it('keeps schools apart and needs permission', async () => {
      const [mine, theirs] = [await world('Mine'), await world('Theirs')];
      await theirs.draft({}, 'Secret thing');
      expect(await mine.refs('search=secret')).toEqual([]);
      await mine.approver.client.get(`${theirs.base}/school-requests`).expect(404);
      await mine.c.get(`${mine.base}/school-requests`).expect(403);
    });
  });

  describe('notifications', () => {
    it('say what, who and why, and link to the request', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const r = await w.submitted({}, 'Kettle');
      await drain();
      const [waiting] = (await w.inbox(w.approver)).items;
      expect(waiting).toMatchObject({ title: 'PR-0001 is waiting for approval', link: `/${w.id}/procurement/requests/${r.id}`, redacted: false, readAt: null });
      expect(waiting.body).toContain('Ama Mensah has asked for Kettle (2 each)');
      expect(waiting.body).toContain('level 1: Bursar');
      expect((await w.inbox(w.rejecter, '?topic=procurement')).total).toBe(1);

      await w.approve(r, 1).expect(200);
      await w.reject(r, 2, 'Too costly').expect(200);
      await drain();
      const told = (await w.inbox(w.requester, '?unread=true&topic=procurement')).items;
      expect(told.map((n) => n.title)).toEqual(['PR-0001 was rejected', 'PR-0001 passed Bursar']);
      expect(told[0].body).toContain(`rejected by ${w.rejecter.user.fullName} at Head. Reason: Too costly`);
      expect(told[1].body).toContain(`approved by ${w.approver.user.fullName}`);

      await delivery.deliverDue(100);
      const mail = sent.find((m) => m.subject === 'PR-0001 was rejected')!;
      expect(mail.body).toContain('Reason: Too costly');
      expect(mail.body).toContain(`/${w.id}/procurement/requests/${r.id}`);

      await w.requester.client.post(`/me/notifications/${told[0].id}/read`).expect(200);
      expect((await w.inbox(w.requester, '?unread=true&topic=procurement')).total).toBe(1);
    });

    it('tell those who were involved when a waiting request is cancelled, and nobody else', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const reader = await w.member([READ_ALL]);
      const r = await w.submitted();
      await drain();
      await w.approve(r, 1).expect(200);
      await drain();
      await w.revoke(w.approver.membership.id, APPROVE);
      // Someone who turns up afterwards had no part in it.
      const latecomer = await w.member([REJECT]);
      expect((await w.cancel(r, 'Nobody left to approve')).status).toBe(200);
      await drain();
      const told = await prisma.notification.findMany({ where: { schoolId: w.id, eventType: 'procurement.cancelled' } });
      // The approver decided on it but can no longer open it; the rejecter was asked and still can.
      expect(told.map((n) => n.recipientUserId)).toEqual([w.rejecter.user.id]);
      expect(told[0].body).toContain('Ama Mensah cancelled procurement request PR-0001');
      expect(told[0].body).toContain('Reason: Nobody left to approve');
      for (const who of [reader, latecomer, w.requester]) expect(told.map((n) => n.recipientUserId)).not.toContain(who.user.id);
      expect((await w.inbox(reader)).total).toBe(0);

      // A draft was never anybody else's concern.
      const before = await prisma.notificationEvent.count({ where: { schoolId: w.id } });
      expect((await w.cancel(await w.draft())).status).toBe(200);
      expect(await prisma.notificationEvent.count({ where: { schoolId: w.id } })).toBe(before);
    });

    it('show nothing of the request once the reader may no longer open it', async () => {
      const w = await world();
      await w.configure('Head');
      await w.submitted({}, 'Kettle');
      await drain();
      await w.revoke(w.rejecter.membership.id, REJECT);
      const [note] = (await w.inbox(w.rejecter)).items;
      expect(note).toMatchObject({ redacted: true, link: null, title: 'Procurement notification', body: 'You no longer have access to this request.' });
      const one = (await w.rejecter.client.get(`/me/notifications/${note.id}`).expect(200)).body as Note;
      expect(JSON.stringify(one)).not.toContain('Kettle');
      // And the email still waiting to go is not sent.
      await delivery.deliverDue(100);
      expect(sent.map((m) => m.to)).toEqual([w.approver.user.email]);
      const skipped = await prisma.notificationDelivery.findFirstOrThrow({ where: { channel: 'EMAIL', notification: { recipientUserId: w.rejecter.user.id } } });
      expect([skipped.status, skipped.skipReason]).toEqual(['SKIPPED', 'NOT_ELIGIBLE']);
    });

    it('are retried without being made twice, and their failure leaves the decision standing', async () => {
      const w = await world();
      await w.configure('Head');
      const r = await w.submitted();
      await drain();
      await w.approve(r, 1).expect(200);
      await drain();
      answers = [{ ok: false, permanent: false, category: 'PROVIDER_UNAVAILABLE', detail: 'HTTP 503' }];
      await delivery.deliverDue(100);
      expect((await w.read(r.id)).status).toBe('APPROVED');
      const failed = await prisma.notificationDelivery.findFirstOrThrow({ where: { channel: 'EMAIL', status: 'RETRY_SCHEDULED' } });
      await prisma.notificationDelivery.update({ where: { id: failed.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
      await delivery.deliverDue(100);
      expect((await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: failed.id } })).status).toBe('SENT');
      // Processing the same events again makes nothing new.
      const count = await prisma.notification.count({ where: { schoolId: w.id } });
      await prisma.notificationEvent.updateMany({ where: { schoolId: w.id }, data: { status: 'PENDING', nextAttemptAt: new Date(Date.now() - 1000) } });
      await drain();
      expect(await prisma.notification.count({ where: { schoolId: w.id } })).toBe(count);
    });

    it('are made once however many decide or process at the same moment, and not for refused decisions', async () => {
      const w = await world();
      await w.configure('Head', 'Board');
      const r = await w.submitted();
      await drain();
      const results = await Promise.all([w.approve(r, 1), w.approve(r, 1), w.reject(r, 1, 'No')]);
      expect(results.map((x) => x.status).sort((a, b) => a - b)).toEqual([200, 409, 409]);
      await w.approve(r, 1).expect(409);
      await Promise.all([drain(), drain(), drain()]);
      const events = await prisma.notificationEvent.findMany({ where: { schoolId: w.id }, orderBy: { createdAt: 'asc' } });
      const outcome = (await w.read(r.id)).status === 'REJECTED' ? ['procurement.awaiting_approval', 'procurement.rejected'] : ['procurement.awaiting_approval', 'procurement.awaiting_approval', 'procurement.level_approved'];
      expect(events.map((e) => e.type).sort((a, b) => a.localeCompare(b))).toEqual(outcome);
      const made = await prisma.notification.findMany({ where: { schoolId: w.id } });
      expect(new Set(made.map((n) => `${n.eventId}:${n.recipientRefId}`)).size).toBe(made.length);
    });
  });
});
