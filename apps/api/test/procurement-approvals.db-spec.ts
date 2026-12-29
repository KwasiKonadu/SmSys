import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { FanOutService } from '../src/notifications/fanout.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

const P = 'school.procurement.';
const CREATE = `${P}requests.create`;
const READ_OWN = `${P}requests.read_own`;
const READ_ALL = `${P}requests.read`;
const APPROVE = `${P}requests.approve`;
const REJECT = `${P}requests.reject`;
const MANAGE = `${P}workflows.manage`;

interface Version { id: string; version: number; levels: { position: number; name: string }[]; requests: number; activatedAt: string | null }
interface Workflow { active: Version | null; draft: Version | null; previous: Version[] }
interface Body {
  id: string; reference: string; status: string; updatedAt: string; mine: boolean; workflowVersion: number | null; blocked: boolean; blockedReason: string | null; decidedAt: string | null;
  approval: { level: number; levels: number; levelName: string } | null;
  actions: { approve: boolean; reject: boolean; cancel: boolean };
  steps: { position: number; name: string; decision: { decision: string; by: string; at: string; comment: string | null } | null }[];
  lines: { id: string }[];
}

describe('Procurement approval', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let fanOut: FanOutService;
  let d: ReturnType<typeof dataWorld>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    fanOut = app.get(FanOutService);
    migrator = await connectMigrator();
    d = dataWorld(app);
  });
  beforeEach(() => truncateAll(migrator));
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  async function world(name = 'Bright Academy') {
    const school = await d.world(name);
    const base = `${school.base}/procurement`;
    const admin = school.admin.client;
    async function member(permissions: string[], staff = false) {
      const made = await d.member(school.id, permissions);
      if (staff) await prisma.staff.create({ data: { schoolId: school.id, firstName: 'Ama', lastName: 'Mensah', userId: made.user.id } });
      return made;
    }
    // The school's administrator holds every permission; take approval away so each test says who has it.
    await prisma.schoolRolePermission.deleteMany({ where: { schoolId: school.id, permission: { in: [APPROVE, REJECT] } } });
    const requester = await member([CREATE, READ_OWN], true);
    const approver = await member([APPROVE, REJECT]);

    const workflow = async () => (await admin.get(`${base}/approval-workflow`).expect(200)).body as Workflow;
    const saveDraft = async (names: string[], basedOn: string | null) => (await admin.put(`${base}/approval-workflow/draft`).send({ levels: names.map((n) => ({ name: n })), basedOn }).expect(200)).body as Workflow;
    const activate = async (versionId: string) => (await admin.post(`${base}/approval-workflow/draft/activate`).send({ versionId }).expect(200)).body as Workflow;
    const configure = async (...names: string[]) => activate((await saveDraft(names, (await workflow()).draft?.id ?? null)).draft!.id);

    const c = requester.client;
    const read = async (id: string, as = c) => (await as.get(`${base}/requests/${id}`).expect(200)).body as Body;
    const draft = async (extra: object = {}) => {
      const r = (await c.post(`${base}/requests`).send({ reason: 'Term supplies', ...extra }).expect(201)).body as Body;
      return (await c.post(`${base}/requests/${r.id}/lines`).send({ description: 'Kettle', unit: 'each', quantity: '1', expectedUpdatedAt: r.updatedAt }).expect(201)).body as Body;
    };
    const submit = async (r: Body) => (await c.post(`${base}/requests/${r.id}/submit`).send({ expectedUpdatedAt: r.updatedAt }).expect(200)).body as Body;
    const submitted = async (extra: object = {}) => submit(await draft(extra));
    const approve = (r: { id: string }, level: number, as = approver.client, comment?: string) => as.post(`${base}/requests/${r.id}/approve`).send({ level, comment });
    const reject = (r: { id: string }, level: number, comment: string | undefined, as = approver.client) => as.post(`${base}/requests/${r.id}/reject`).send({ level, comment });
    const revoke = (membershipId: string, permission: string) =>
      prisma.schoolRolePermission.deleteMany({ where: { permission, schoolRole: { assignments: { some: { membershipId } } } } });
    return { ...school, base, admin, member, requester, approver, c, workflow, saveDraft, activate, configure, read, draft, submit, submitted, approve, reject, revoke };
  }

  const audits = async (schoolId: string, type: 'PROCUREMENT_WORKFLOW_CHANGED' | 'PROCUREMENT_REQUEST_DECIDED') =>
    (await prisma.auditEvent.findMany({ where: { schoolId, type }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] }))
      .map((e) => ({ actorUserId: e.actorUserId, ...(e.metadata as { action: string; level?: number; comment?: string | null; reference?: string; workflowVersion?: number; version?: number }) }));
  const notified = async (schoolId: string) => {
    while (await fanOut.next());
    // Only what people are shown: a message overtaken before it was made is kept, but hidden.
    return (await prisma.notification.findMany({ where: { schoolId, inApp: true, eventType: { startsWith: 'procurement.' } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }))
      .map((n) => ({ type: n.eventType.slice('procurement.'.length), userId: n.recipientUserId, title: n.title, body: n.body }));
  };

  describe('who sees what', () => {
    it('shows one’s own with read_own, and everything, drafts included, with read or approve', async () => {
      const w = await world();
      const mine = await w.draft();
      const colleague = await w.member([CREATE, READ_OWN], true);
      const reader = await w.member([READ_ALL]);
      const onlyApprove = await w.member([APPROVE]);
      const onlyReject = await w.member([REJECT]);

      expect((await w.read(mine.id)).mine).toBe(true);
      await colleague.client.get(`${w.base}/requests/${mine.id}`).expect(404);
      await colleague.client.get(`${w.base}/school-requests`).expect(403);
      for (const viewer of [reader, onlyApprove, onlyReject]) {
        const seen = await w.read(mine.id, viewer.client);
        expect(seen).toMatchObject({ mine: false, status: 'DRAFT', actions: { approve: false, reject: false, cancel: false } });
        expect((await viewer.client.get(`${w.base}/school-requests`).expect(200)).body.items.map((i: Body) => i.id)).toEqual([mine.id]);
      }
    });

    it('lets an approver look at another’s draft but not edit, cancel or submit it', async () => {
      const w = await world();
      const r = await w.draft();
      // Even one who may raise requests of their own.
      const approver = await w.member([APPROVE, REJECT, CREATE, READ_OWN], true);
      const stamp = { expectedUpdatedAt: r.updatedAt };
      await w.read(r.id, approver.client);
      for (const attempt of [
        approver.client.patch(`${w.base}/requests/${r.id}`).send({ reason: 'Mine', ...stamp }),
        approver.client.post(`${w.base}/requests/${r.id}/lines`).send({ description: 'Pen', unit: 'each', quantity: '1', ...stamp }),
        approver.client.patch(`${w.base}/requests/${r.id}/lines/${r.lines[0].id}`).send({ quantity: '9', ...stamp }),
        approver.client.delete(`${w.base}/requests/${r.id}/lines/${r.lines[0].id}`).query(stamp),
        approver.client.post(`${w.base}/requests/${r.id}/submit`).send(stamp),
        approver.client.post(`${w.base}/requests/${r.id}/cancel`).send(stamp),
      ]) await attempt.expect(404);
      expect((await w.read(r.id)).updatedAt).toBe(r.updatedAt);
    });

    it('accepts the priorities Normal, High and Urgent only', async () => {
      const w = await world();
      for (const priority of ['NORMAL', 'HIGH', 'URGENT']) await w.c.post(`${w.base}/requests`).send({ reason: 'x y', priority }).expect(201);
      await w.c.post(`${w.base}/requests`).send({ reason: 'x y', priority: 'LOW' }).expect(400);
      await w.approver.client.get(`${w.base}/school-requests?priority=LOW`).expect(400);
      expect((await w.approver.client.get(`${w.base}/school-requests?priority=HIGH`).expect(200)).body.total).toBe(1);
    });

    it('keeps each school’s requests and workflow to itself', async () => {
      const [mine, theirs] = [await world('Mine'), await world('Theirs')];
      await theirs.configure('Head');
      const foreign = await theirs.submitted();
      await mine.approver.client.get(`${mine.base}/requests/${foreign.id}`).expect(404);
      await mine.approve(foreign, 1).expect(404);
      await mine.approver.client.get(`${theirs.base}/school-requests`).expect(404);
      expect((await mine.workflow()).active).toBeNull();
      const version = (await theirs.workflow()).active!.id;
      await mine.admin.post(`${mine.base}/approval-workflow/draft/activate`).send({ versionId: version }).expect(409);
    });
  });

  describe('workflow configuration', () => {
    it('is drafted, activated and replaced by new versions, keeping the old', async () => {
      const w = await world();
      expect(await w.workflow()).toEqual({ active: null, draft: null, previous: [] });
      let state = await w.saveDraft(['  Department   head '], null);
      expect(state.draft).toMatchObject({ version: 1, activatedAt: null, levels: [{ position: 1, name: 'Department head' }] });
      state = await w.saveDraft(['Bursar', 'Head'], state.draft!.id);
      expect(state.draft!.version).toBe(1);
      state = await w.activate(state.draft!.id);
      expect(state).toMatchObject({ draft: null, active: { version: 1, levels: [{ name: 'Bursar' }, { name: 'Head' }] } });
      const first = state.active!;

      state = await w.saveDraft(['Head', 'Bursar', 'Board'], null);
      expect(state).toMatchObject({ active: { id: first.id }, draft: { version: 2 } });
      state = await w.activate(state.draft!.id);
      expect(state.active).toMatchObject({ version: 2, levels: [{ position: 1, name: 'Head' }, { position: 2, name: 'Bursar' }, { position: 3, name: 'Board' }] });
      expect(state.previous.map((v) => [v.version, v.levels.map((l) => l.name)])).toEqual([[1, ['Bursar', 'Head']]]);
      expect((await audits(w.id, 'PROCUREMENT_WORKFLOW_CHANGED')).map((a) => [a.action, a.version])).toEqual([['created', 1], ['edited', 1], ['activated', 1], ['edited', 2], ['activated', 2]]);
    });

    it('never changes an activated version', async () => {
      const w = await world();
      const version = (await w.configure('Head')).active!.id;
      await w.admin.delete(`${w.base}/approval-workflow/draft`).query({ versionId: version }).expect(409);
      await w.admin.post(`${w.base}/approval-workflow/draft/activate`).send({ versionId: version }).expect(409);
      await expect(prisma.procurementWorkflowLevel.updateMany({ where: { versionId: version }, data: { name: 'Changed' } })).rejects.toThrow();
      await expect(prisma.procurementWorkflowLevel.create({ data: { schoolId: w.id, versionId: version, position: 2, name: 'Extra' } })).rejects.toThrow();
    });

    it('refuses empty, unnamed and excessive levels, stale edits and people without the permission', async () => {
      const w = await world();
      const put = (body: object, as = w.admin) => as.put(`${w.base}/approval-workflow/draft`).send(body);
      for (const levels of [[], [{ name: '' }], [{ name: '..' }], [{ name: 'x'.repeat(61) }], Array.from({ length: 11 }, () => ({ name: 'L' }))]) await put({ levels, basedOn: null }).expect(400);
      const draft = (await w.saveDraft(['One'], null)).draft!;
      expect((await put({ levels: [{ name: 'Two' }], basedOn: null }).expect(409)).body.code).toBe('STALE_UPDATE');
      await w.saveDraft(['Two'], draft.id);
      await put({ levels: [{ name: 'Three' }], basedOn: draft.id }).expect(409);
      await w.admin.post(`${w.base}/approval-workflow/draft/activate`).send({ versionId: draft.id }).expect(409);
      await w.approver.client.get(`${w.base}/approval-workflow`).expect(403);
      await put({ levels: [{ name: 'Sneak' }], basedOn: null }, w.approver.client).expect(403);
      const manager = await w.member([MANAGE]);
      const current = (await manager.client.get(`${w.base}/approval-workflow`).expect(200)).body as Workflow;
      await manager.client.delete(`${w.base}/approval-workflow/draft`).query({ versionId: current.draft!.id }).expect(200);
      expect((await w.workflow()).draft).toBeNull();
    });

    it('leaves submitted requests on the version they were submitted under', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const old = await w.submitted();
      await w.configure('Board');
      const fresh = await w.submitted();
      expect(await w.read(old.id)).toMatchObject({ workflowVersion: 1, approval: { level: 1, levels: 2, levelName: 'Bursar' } });
      expect(fresh).toMatchObject({ workflowVersion: 2, approval: { level: 1, levels: 1, levelName: 'Board' } });
      await w.approve(old, 1).expect(200);
      expect((await w.approve(old, 2).expect(200)).body.status).toBe('APPROVED');
      expect((await w.workflow()).previous[0].requests).toBe(1);
    });
  });

  describe('approval', () => {
    it('passes each level in turn, by any holder of the permission and even the same one twice', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head', 'Board');
      const r = await w.submitted();
      const second = await w.member([APPROVE]);
      expect((await w.read(r.id, second.client)).actions).toEqual({ approve: true, reject: false, cancel: false });
      expect((await w.approve(r, 2).expect(409)).body.code).toBe('LEVEL_ALREADY_DECIDED');

      let now = (await w.approve(r, 1, second.client, 'Within budget').expect(200)).body as Body;
      expect(now).toMatchObject({ status: 'SUBMITTED', approval: { level: 2, levelName: 'Head' }, decidedAt: null });
      expect((await w.approve(r, 1).expect(409)).body.code).toBe('LEVEL_ALREADY_DECIDED');
      await w.approve(r, 2, second.client).expect(200);
      now = (await w.approve(r, 3, second.client).expect(200)).body as Body;
      expect(now.status).toBe('APPROVED');
      expect(now.decidedAt).not.toBeNull();
      expect(now.steps.map((s) => [s.name, s.decision!.decision, s.decision!.comment])).toEqual([['Bursar', 'APPROVED', 'Within budget'], ['Head', 'APPROVED', null], ['Board', 'APPROVED', null]]);
      expect(now.steps.every((s) => s.decision!.by === second.user.fullName && !!s.decision!.at)).toBe(true);
      expect((await w.approve(r, 3).expect(409)).body.code).toBe('REQUEST_NOT_AWAITING');
      const log = await audits(w.id, 'PROCUREMENT_REQUEST_DECIDED');
      expect(log.map((a) => [a.action, a.level, a.reference, a.workflowVersion, a.actorUserId])).toEqual([1, 2, 3].map((level) => ['approved', level, 'PR-0001', 1, second.user.id]));
    });

    it('is not open to the requester, whatever they hold', async () => {
      const w = await world();
      await w.configure('Head');
      const both = await w.member([CREATE, READ_OWN, APPROVE, REJECT], true);
      const made = (await both.client.post(`${w.base}/requests`).send({ reason: 'My own' }).expect(201)).body as Body;
      const lined = (await both.client.post(`${w.base}/requests/${made.id}/lines`).send({ description: 'Pen', unit: 'each', quantity: '1', expectedUpdatedAt: made.updatedAt }).expect(201)).body as Body;
      const sent = (await both.client.post(`${w.base}/requests/${made.id}/submit`).send({ expectedUpdatedAt: lined.updatedAt }).expect(200)).body as Body;
      expect(sent.actions).toEqual({ approve: false, reject: false, cancel: false });
      expect((await w.approve(sent, 1, both.client).expect(403)).body.code).toBe('OWN_REQUEST');
      expect((await w.reject(sent, 1, 'No', both.client).expect(403)).body.code).toBe('OWN_REQUEST');
      expect((await w.read(sent.id, both.client)).status).toBe('SUBMITTED');
    });

    it('asks for the permission, the membership and the account as they are at that moment', async () => {
      const w = await world();
      await w.configure('Head', 'Board');
      const r = await w.submitted();
      const [revoked, suspended, deactivated, unverified] = [await w.member([APPROVE]), await w.member([APPROVE]), await w.member([APPROVE]), await w.member([APPROVE])];
      await w.revoke(revoked.membership.id, APPROVE);
      await w.approve(r, 1, revoked.client).expect(403);
      await prisma.schoolMembership.update({ where: { id: suspended.membership.id }, data: { status: 'SUSPENDED' } });
      await w.approve(r, 1, suspended.client).expect(404);
      await prisma.user.update({ where: { id: deactivated.user.id }, data: { status: 'DEACTIVATED' } });
      await w.approve(r, 1, deactivated.client).expect(401);
      await prisma.schoolMembership.update({ where: { id: unverified.membership.id }, data: { requiresVerifiedEmail: true } });
      await prisma.user.update({ where: { id: unverified.user.id }, data: { emailVerifiedAt: null } });
      expect((await w.approve(r, 1, unverified.client)).status).toBeGreaterThanOrEqual(403);
      expect((await w.read(r.id)).approval!.level).toBe(1);
      await w.approve(r, 1).expect(200);
    });

    it('says when nobody is left to approve, and lets the requester cancel and start again', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const r = await w.submitted();
      await w.approve(r, 1).expect(200);
      await w.revoke(w.approver.membership.id, APPROVE);
      const stuck = await w.read(r.id);
      expect(stuck).toMatchObject({ status: 'SUBMITTED', blocked: true, blockedReason: expect.stringMatching(/Nobody other than the requester/), actions: { cancel: true } });
      await w.approve(r, 2).expect(403);
      const colleague = await w.member([CREATE, READ_OWN], true);
      await colleague.client.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: stuck.updatedAt }).expect(404);
      const gone = (await w.c.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: stuck.updatedAt }).expect(200)).body as Body;
      expect(gone).toMatchObject({ status: 'CANCELLED', blocked: false, actions: { cancel: false } });
      // What happened before stays: the lines, the level already passed, and a record of the cancellation.
      expect(gone.lines).toHaveLength(1);
      expect(gone.steps[0].decision).toMatchObject({ decision: 'APPROVED' });
      const events = await prisma.auditEvent.findMany({ where: { schoolId: w.id, type: 'PROCUREMENT_REQUEST_CHANGED' } });
      const cancelled = events.filter((e) => (e.metadata as { action: string }).action === 'cancelled');
      expect(cancelled.map((e) => [e.actorUserId, (e.metadata as { from: string }).from])).toEqual([[w.requester.user.id, 'SUBMITTED']]);
      await w.approve(r, 2).expect(403);
    });

    it('refuses the requester’s withdrawal while anyone else may approve, as things stand when asked', async () => {
      const w = await world();
      await w.configure('Head');
      const r = await w.submitted();
      const cancel = (stamp: string) => w.c.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: stamp });
      expect(r.actions.cancel).toBe(false);
      expect((await cancel(r.updatedAt).expect(409)).body.code).toBe('REQUEST_CAN_BE_APPROVED');

      // The screen said it was stuck, but someone has since been given the permission.
      await w.revoke(w.approver.membership.id, APPROVE);
      expect((await w.read(r.id)).actions.cancel).toBe(true);
      const newcomer = await w.member([APPROVE]);
      expect((await cancel(r.updatedAt).expect(409)).body.code).toBe('REQUEST_CAN_BE_APPROVED');
      expect((await w.read(r.id)).status).toBe('SUBMITTED');
      const log = await prisma.auditEvent.findMany({ where: { schoolId: w.id, type: 'PROCUREMENT_REQUEST_CHANGED' } });
      expect(log.some((e) => (e.metadata as { action: string }).action === 'cancelled')).toBe(false);

      // The other way about: the screen offered nothing, and the last approver has since left.
      await prisma.schoolMembership.update({ where: { id: newcomer.membership.id }, data: { status: 'SUSPENDED' } });
      expect((await cancel(r.updatedAt).expect(200)).body.status).toBe('CANCELLED');
    });
  });

  describe('rejection', () => {
    it('needs its own permission and a reason, ends the request and shows why', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const r = await w.submitted();
      const approveOnly = await w.member([APPROVE]);
      await w.reject(r, 1, 'No', approveOnly.client).expect(403);
      const rejecter = await w.member([REJECT]);
      for (const comment of [undefined, '', '   ', '...']) {
        expect((await w.reject(r, 1, comment, rejecter.client).expect(400)).body.message).toEqual(['comment: Say why it is rejected']);
      }
      await w.approve(r, 1).expect(200);
      const out = (await w.reject(r, 2, 'Too costly this term', rejecter.client).expect(200)).body as Body;
      expect(out).toMatchObject({ status: 'REJECTED', actions: { approve: false, reject: false, cancel: false } });
      expect((await w.read(r.id)).steps[1].decision).toMatchObject({ decision: 'REJECTED', comment: 'Too costly this term', by: rejecter.user.fullName });
      for (const attempt of [
        w.approve(r, 2),
        w.reject(r, 2, 'Again'),
        w.c.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: out.updatedAt }),
        w.c.patch(`${w.base}/requests/${r.id}`).send({ reason: 'Please', expectedUpdatedAt: out.updatedAt }),
      ]) await attempt.expect(409);
      await expect(prisma.procurementRequest.update({ where: { id: r.id }, data: { status: 'SUBMITTED', decidedAt: null } })).rejects.toThrow(/closed request/);
      expect((await audits(w.id, 'PROCUREMENT_REQUEST_DECIDED')).at(-1)).toMatchObject({ action: 'rejected', level: 2, comment: 'Too costly this term' });
    });

    it('lets one holding only that permission see every request and reject, but not approve or change it', async () => {
      const w = await world();
      await w.configure('Head');
      const [draft, waiting] = [await w.draft(), await w.submitted()];
      const rejecter = await w.member([REJECT]);
      const list = (await rejecter.client.get(`${w.base}/school-requests`).expect(200)).body;
      expect(list.items.map((i: Body) => i.id).sort()).toEqual([draft.id, waiting.id].sort());
      expect((await w.read(draft.id, rejecter.client)).actions).toEqual({ approve: false, reject: false, cancel: false });
      expect((await w.read(waiting.id, rejecter.client)).actions).toEqual({ approve: false, reject: true, cancel: false });
      await w.approve(waiting, 1, rejecter.client).expect(403);
      await rejecter.client.post(`${w.base}/requests/${waiting.id}/cancel`).send({ expectedUpdatedAt: waiting.updatedAt }).expect(403);
      await w.reject(draft, 1, 'No', rejecter.client).expect(409);
      await w.reject(waiting, 1, 'No', rejecter.client).expect(200);

      const other = await world('Other');
      const foreign = await other.draft();
      await rejecter.client.get(`${w.base}/requests/${foreign.id}`).expect(404);
    });
  });

  describe('listing', () => {
    it('finds requests by status, priority, person, reference and department, longest waiting first', async () => {
      const w = await world();
      await w.configure('Head');
      const first = await w.submitted({ reason: 'Chalk', priority: 'URGENT' });
      const second = await w.submitted({ reason: 'Balls' });
      await w.draft({ reason: 'Later' });
      const list = async (query: string) => (await w.approver.client.get(`${w.base}/school-requests?${query}`).expect(200)).body.items.map((i: { reference: string }) => i.reference);
      expect(await list('status=SUBMITTED')).toEqual([first.reference, second.reference]);
      expect(await list('')).toEqual(['PR-0003', 'PR-0002', 'PR-0001']);
      expect(await list('priority=URGENT')).toEqual(['PR-0001']);
      expect(await list('search=mensah&status=DRAFT')).toEqual(['PR-0003']);
      expect(await list('search=PR-0002')).toEqual(['PR-0002']);
      await w.approve(first, 1).expect(200);
      expect(await list('status=APPROVED')).toEqual(['PR-0001']);
    });
  });

  describe('at the same moment', () => {
    it('clears a level once, however many approve it', async () => {
      const w = await world();
      await w.configure('Head', 'Board');
      const r = await w.submitted();
      const others = [await w.member([APPROVE]), await w.member([APPROVE])];
      const results = await Promise.all([w.approve(r, 1), ...others.map((o) => w.approve(r, 1, o.client)), w.approve(r, 1)]);
      expect(results.map((x) => x.status).sort((a, b) => a - b)).toEqual([200, 409, 409, 409]);
      expect(await w.read(r.id)).toMatchObject({ status: 'SUBMITTED', approval: { level: 2 } });
      expect(await audits(w.id, 'PROCUREMENT_REQUEST_DECIDED')).toHaveLength(1);
      expect((await notified(w.id)).filter((n) => n.type === 'level_approved')).toHaveLength(1);
    });

    it('reaches one outcome when approval, rejection and cancellation collide', async () => {
      const w = await world();
      await w.configure('Head');
      const r = await w.submitted();
      const results = await Promise.all([w.approve(r, 1), w.reject(r, 1, 'No'), w.c.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: r.updatedAt })]);
      expect(results.map((x) => x.status).sort((a, b) => a - b)).toEqual([200, 409, 409]);
      // Someone could approve it, so the cancellation is never the one that wins.
      expect(results[2].status).toBe(409);
      expect(['APPROVED', 'REJECTED']).toContain((await w.read(r.id)).status);
      expect(await audits(w.id, 'PROCUREMENT_REQUEST_DECIDED')).toHaveLength(1);
      expect(await prisma.procurementDecision.count({ where: { requestId: r.id } })).toBe(1);
    });

    it('reaches one outcome when a blocked request is rejected and cancelled together', async () => {
      const w = await world();
      await w.configure('Head');
      const r = await w.submitted();
      const rejecter = await w.member([REJECT]);
      await w.revoke(w.approver.membership.id, APPROVE);
      const results = await Promise.all([w.reject(r, 1, 'No', rejecter.client), w.c.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: r.updatedAt })]);
      expect(results.map((x) => x.status).sort((a, b) => a - b)).toEqual([200, 409]);
      const end = await w.read(r.id);
      expect(['REJECTED', 'CANCELLED']).toContain(end.status);
      expect(await prisma.procurementDecision.count({ where: { requestId: r.id } })).toBe(end.status === 'REJECTED' ? 1 : 0);
    });

    it('pins a request submitted during an activation to one whole version', async () => {
      const w = await world();
      await w.configure('One');
      const drafts = [await w.draft(), await w.draft(), await w.draft()];
      const next = (await w.saveDraft(['A', 'B'], null)).draft!;
      const [, ...sent] = await Promise.all([w.activate(next.id), ...drafts.map((r) => w.submit(r))]);
      for (const r of sent) expect([[1, 1], [2, 2]]).toContainEqual([r.workflowVersion, r.approval!.levels]);
    });
  });

  describe('notifications', () => {
    it('tell approvers what waits and the requester what was decided, once each', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const second = await w.member([APPROVE]);
      const r = await w.submitted();
      let sent = await notified(w.id);
      expect(sent.map((n) => n.type)).toEqual(['awaiting_approval', 'awaiting_approval']);
      expect(new Set(sent.map((n) => n.userId))).toEqual(new Set([w.approver.user.id, second.user.id]));
      expect(sent[0]).toMatchObject({ title: 'PR-0001 is waiting for approval', body: expect.stringContaining('Bursar') });

      await w.approve(r, 1).expect(200);
      await w.approve(r, 2).expect(200);
      sent = await notified(w.id);
      expect(sent.filter((n) => n.userId === w.requester.user.id).map((n) => n.type)).toEqual(['level_approved', 'approved']);
      // Level two was decided before anyone was told it was waiting, so that message is not offered.
      expect(sent.filter((n) => n.type === 'awaiting_approval' && n.body.includes('Head'))).toHaveLength(0);
      expect(await prisma.notificationEvent.count({ where: { schoolId: w.id, type: { startsWith: 'procurement.' } } })).toBe(4);

      const no = await w.submitted();
      await w.reject(no, 1, 'Secret reason').expect(200);
      const rejection = (await notified(w.id)).filter((n) => n.type === 'rejected');
      expect(rejection).toEqual([expect.objectContaining({ userId: w.requester.user.id })]);
      // The requester, who may open the request, is told why.
      expect(rejection[0].body).toContain('Reason: Secret reason');
    });

    it('tell everyone who may approve or reject, once each, and nobody who may only look', async () => {
      const w = await world();
      await w.configure('Bursar', 'Head');
      const approveOnly = await w.member([APPROVE]);
      const rejectOnly = await w.member([REJECT]);
      await w.member([READ_ALL]);
      // `approver` holds both permissions.
      const deciders = [w.approver.user.id, approveOnly.user.id, rejectOnly.user.id];
      const told = async () => (await notified(w.id)).filter((n) => n.type === 'awaiting_approval').map((n) => n.userId!).sort((a, b) => a.localeCompare(b));
      const each = (times: number) => Array.from({ length: times }, () => deciders).flat().sort((a, b) => a.localeCompare(b));

      const draft = await w.draft();
      expect(await notified(w.id)).toEqual([]);
      expect(await prisma.notificationEvent.count({ where: { schoolId: w.id, type: { startsWith: 'procurement.' } } })).toBe(0);

      const r = await w.submit(draft);
      expect(await told()).toEqual(each(1));
      await w.approve(r, 1).expect(200);
      expect(await told()).toEqual(each(2));
    });
  });

  it('shows workflow changes in the school’s history', async () => {
    const w = await world();
    await w.configure('Head');
    const history = (await w.admin.get(`/schools/${w.id}/configuration-history`).expect(200)).body.events as { type: string }[];
    expect(history.map((e) => e.type)).toContain('PROCUREMENT_WORKFLOW_CHANGED');
  });
});
