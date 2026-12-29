import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

const P = 'school.procurement.';
const CREATE = `${P}requests.create`;
const READ_OWN = `${P}requests.read_own`;
const READ_ALL = `${P}requests.read`;
const APPROVE = `${P}requests.approve`;

interface Line { id: string; itemId: string | null; description: string; unit: string; quantity: string; estimatedUnitCost: string | null; estimatedTotal: string | null; specifications: string | null; unavailable: string | null }
interface Body { id: string; reference: string; status: string; reason: string; priority: string; neededBy: string | null; updatedAt: string; submittedAt: string | null; currency: string; approval: { level: number; levels: number } | null; lines: Line[]; totals: { lineCount: number; estimatedLines: number; estimatedTotal: string | null }; department: { id: string } | null }

describe('Procurement requests', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let d: ReturnType<typeof dataWorld>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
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

    async function requester(permissions = [CREATE, READ_OWN], link = true) {
      const member = await d.member(school.id, permissions);
      const staff = link ? await prisma.staff.create({ data: { schoolId: school.id, firstName: 'Ama', lastName: 'Mensah', userId: member.user.id } }) : null;
      return { ...member, staffId: staff?.id ?? '' };
    }
    const me = await requester();
    const categoryId = (await admin.post(`${base}/categories`).send({ name: 'Stationery' }).expect(201)).body.id as string;
    const item = async (itemName = 'Chalk', unit = 'box') => (await admin.post(`${base}/items`).send({ name: itemName, categoryId, unit }).expect(201)).body.id as string;

    const department = async (departmentName = 'Science', member = true) => {
      const row = await prisma.staffDepartment.create({ data: { schoolId: school.id, name: departmentName, nameKey: departmentName.toLowerCase() } });
      if (member) await prisma.staffDepartmentMember.create({ data: { schoolId: school.id, departmentId: row.id, staffId: me.staffId } });
      return row.id;
    };

    async function workflow(levels = 2) {
      const version = (await prisma.procurementWorkflowVersion.count({ where: { schoolId: school.id } })) + 1;
      const row = await prisma.procurementWorkflowVersion.create({ data: { schoolId: school.id, version } });
      for (let position = 1; position <= levels; position++) {
        await prisma.procurementWorkflowLevel.create({ data: { schoolId: school.id, versionId: row.id, position, name: `Level ${position}` } });
      }
      await prisma.procurementWorkflowVersion.updateMany({ where: { schoolId: school.id, isActive: true }, data: { isActive: false } });
      await prisma.procurementWorkflowVersion.update({ where: { id: row.id }, data: { isActive: true, activatedAt: new Date() } });
      return row.id;
    }

    const c = me.client;
    const draft = async (extra: object = {}) => (await c.post(`${base}/requests`).send({ reason: 'Term supplies', ...extra }).expect(201)).body as Body;
    const add = async (r: Body, line: object = { description: 'Kettle', unit: 'each', quantity: '1' }) =>
      (await c.post(`${base}/requests/${r.id}/lines`).send({ ...line, expectedUpdatedAt: r.updatedAt }).expect(201)).body as Body;
    const submit = (r: Body) => c.post(`${base}/requests/${r.id}/submit`).send({ expectedUpdatedAt: r.updatedAt });
    const read = async (id: string) => (await c.get(`${base}/requests/${id}`).expect(200)).body as Body;
    return { ...school, base, admin, me, c, requester, categoryId, item, department, workflow, draft, add, submit, read };
  }

  const events = async (schoolId: string) =>
    (await prisma.auditEvent.findMany({ where: { schoolId, type: { in: ['PROCUREMENT_REQUEST_CHANGED', 'PROCUREMENT_REQUEST_SUBMITTED'] } }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] }))
      .map((e) => ({ type: e.type, actorUserId: e.actorUserId, ...(e.metadata as { action: string; reference: string; requestId: string }) }));

  describe('drafts', () => {
    it('are numbered, worded, edited and cancelled, and every step is recorded', async () => {
      const w = await world();
      const made = await w.draft({ priority: 'URGENT', neededBy: '2027-03-01' });
      expect(made).toMatchObject({ reference: 'PR-0001', status: 'DRAFT', priority: 'URGENT', neededBy: '2027-03-01', currency: 'GHS', lines: [] });
      expect((await w.draft()).reference).toBe('PR-0002');

      const edited = (await w.c.patch(`${w.base}/requests/${made.id}`).send({ reason: 'For the lab', priority: 'HIGH', neededBy: null, expectedUpdatedAt: made.updatedAt }).expect(200)).body as Body;
      expect(edited).toMatchObject({ reason: 'For the lab', priority: 'HIGH', neededBy: null, reference: 'PR-0001' });
      const cancelled = (await w.c.post(`${w.base}/requests/${made.id}/cancel`).send({ expectedUpdatedAt: edited.updatedAt }).expect(200)).body as Body;
      expect(cancelled.status).toBe('CANCELLED');
      // Its number stays taken.
      expect((await w.draft()).reference).toBe('PR-0003');

      const log = (await events(w.id)).filter((e) => e.requestId === made.id);
      expect(log.map((e) => e.action)).toEqual(['created', 'edited', 'cancelled']);
      expect(log.every((e) => e.actorUserId === w.me.user.id && e.reference === 'PR-0001')).toBe(true);
    });

    it('cannot be changed once cancelled, and are never deleted', async () => {
      const w = await world();
      const r = await w.add(await w.draft());
      const gone = (await w.c.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: r.updatedAt }).expect(200)).body as Body;
      const stamp = { expectedUpdatedAt: gone.updatedAt };
      const attempts = [
        w.c.patch(`${w.base}/requests/${r.id}`).send({ reason: 'Again', ...stamp }),
        w.c.post(`${w.base}/requests/${r.id}/lines`).send({ description: 'Pen', unit: 'each', quantity: '1', ...stamp }),
        w.c.patch(`${w.base}/requests/${r.id}/lines/${r.lines[0].id}`).send({ quantity: '3', ...stamp }),
        w.c.delete(`${w.base}/requests/${r.id}/lines/${r.lines[0].id}`).query(stamp),
        w.c.post(`${w.base}/requests/${r.id}/cancel`).send(stamp),
        w.submit(gone),
      ];
      for (const attempt of attempts) expect((await attempt.expect(409)).body.code).toBe('REQUEST_NOT_DRAFT');
      await w.c.delete(`${w.base}/requests/${r.id}`).expect(404);
    });

    it('refuse a change made from an older copy', async () => {
      const w = await world();
      const first = await w.draft();
      const second = await w.add(first);
      expect(second.updatedAt).not.toBe(first.updatedAt);
      for (const attempt of [
        w.c.patch(`${w.base}/requests/${first.id}`).send({ reason: 'Stale', expectedUpdatedAt: first.updatedAt }),
        w.c.delete(`${w.base}/requests/${first.id}/lines/${second.lines[0].id}`).query({ expectedUpdatedAt: first.updatedAt }),
        w.submit(first),
      ]) expect((await attempt.expect(409)).body.code).toBe('STALE_UPDATE');
      // The version must be said at all.
      await w.c.patch(`${w.base}/requests/${first.id}`).send({ reason: 'Blind' }).expect(400);
    });

    it('refuse bad input', async () => {
      const w = await world();
      for (const bad of [{}, { reason: '' }, { reason: ' .. ' }, { reason: 'x'.repeat(2001) }, { priority: 'LOW' }, { neededBy: '2020-01-01' }, { neededBy: '2027-02-30' }, { neededBy: '2099-01-01' }, { status: 'APPROVED' }, { currency: 'USD' }, { requesterStaffId: w.me.staffId }]) {
        const body = Object.keys(bad).length === 0 || 'reason' in bad ? bad : { reason: 'Fine', ...bad };
        await w.c.post(`${w.base}/requests`).send(body).expect(400);
      }
    });
  });

  describe('lines', () => {
    it('take catalogue items with the wording of the moment, and free text without touching the catalogue', async () => {
      const w = await world();
      const chalk = await w.item('Chalk', 'box');
      let r = await w.add(await w.draft(), { itemId: chalk, quantity: '3', estimatedUnitCost: '12.50', specifications: 'White' });
      r = await w.add(r, { description: '  Lab   kettle ', unit: 'each', quantity: '2.5', estimatedUnitCost: '0.33' });
      r = await w.add(r, { description: 'Unpriced', unit: 'each', quantity: '1' });
      expect(r.lines.map((l) => [l.description, l.unit, l.quantity, l.estimatedUnitCost, l.estimatedTotal])).toEqual([
        ['Chalk', 'box', '3', '12.50', '37.50'],
        ['Lab kettle', 'each', '2.5', '0.33', '0.83'],
        ['Unpriced', 'each', '1', null, null],
      ]);
      expect(r.totals).toEqual({ lineCount: 3, estimatedLines: 2, estimatedTotal: '38.33' });
      expect(await prisma.procurementItem.count({ where: { schoolId: w.id } })).toBe(1);

      await w.admin.patch(`${w.base}/items/${chalk}`).send({ name: 'Dustless chalk', unit: 'carton' }).expect(200);
      expect((await w.read(r.id)).lines[0]).toMatchObject({ description: 'Chalk', unit: 'box' });
    });

    it('can be changed, swapped between catalogue and free text, and removed', async () => {
      const w = await world();
      const [chalk, pens] = [await w.item('Chalk', 'box'), await w.item('Pens', 'pack')];
      let r = await w.add(await w.draft(), { itemId: chalk, quantity: '1', estimatedUnitCost: '5' });
      const lineId = r.lines[0].id;
      const patch = async (body: object, status = 200) => {
        const res = await w.c.patch(`${w.base}/requests/${r.id}/lines/${lineId}`).send({ ...body, expectedUpdatedAt: r.updatedAt }).expect(status);
        if (status === 200) r = res.body as Body;
        return res;
      };
      await patch({ quantity: '4', estimatedUnitCost: null, specifications: 'Coloured' });
      expect(r.lines[0]).toMatchObject({ quantity: '4', estimatedUnitCost: null, specifications: 'Coloured' });
      await patch({ itemId: pens });
      expect(r.lines[0]).toMatchObject({ itemId: pens, description: 'Pens', unit: 'pack', quantity: '4' });
      await patch({ description: 'My own words' }, 400);
      await patch({ itemId: null }, 400);
      await patch({ itemId: null, description: 'Gel pens', unit: 'each' });
      expect(r.lines[0]).toMatchObject({ itemId: null, description: 'Gel pens', unit: 'each' });
      r = (await w.c.delete(`${w.base}/requests/${r.id}/lines/${lineId}`).query({ expectedUpdatedAt: r.updatedAt }).expect(200)).body;
      expect(r.lines).toEqual([]);
      expect((await events(w.id)).map((e) => e.action)).toEqual(['created', 'line_added', 'line_changed', 'line_changed', 'line_changed', 'line_removed']);
    });

    it('refuse quantities and costs outside the limits, and incomplete or mixed entries', async () => {
      const w = await world();
      const chalk = await w.item();
      const r = await w.draft();
      const good = { description: 'Pen', unit: 'each', quantity: '1' };
      for (const bad of [
        { quantity: '0' }, { quantity: '-1' }, { quantity: '1.2345' }, { quantity: '1000001' }, { quantity: 'ten' }, { quantity: undefined },
        { estimatedUnitCost: '0' }, { estimatedUnitCost: '1.999' }, { estimatedUnitCost: '100000001' }, { estimatedUnitCost: '-3' },
        { description: '' }, { description: undefined }, { unit: undefined }, { itemId: chalk }, { position: 9 }, { specifications: 'x'.repeat(1001) },
      ]) {
        await w.c.post(`${w.base}/requests/${r.id}/lines`).send({ ...good, ...bad, expectedUpdatedAt: r.updatedAt }).expect(400);
      }
      const largest = await w.add(r, { description: 'Most', unit: 'each', quantity: '1000000', estimatedUnitCost: '100000000' });
      expect(largest.totals.estimatedTotal).toBe('100000000000000.00');
    });

    it('offer and accept only items that are active in an active category', async () => {
      const w = await world();
      const [chalk, pens] = [await w.item('Chalk'), await w.item('Pens')];
      await w.admin.patch(`${w.base}/items/${pens}`).send({ status: 'INACTIVE' }).expect(200);
      const offered = async () => (await w.c.get(`${w.base}/request-options`).expect(200)).body.items.map((i: { name: string }) => i.name);
      expect(await offered()).toEqual(['Chalk']);
      const r = await w.draft();
      await w.c.post(`${w.base}/requests/${r.id}/lines`).send({ itemId: pens, quantity: '1', expectedUpdatedAt: r.updatedAt }).expect(400);
      await w.admin.patch(`${w.base}/categories/${w.categoryId}`).send({ status: 'INACTIVE' }).expect(200);
      expect(await offered()).toEqual([]);
      await w.c.post(`${w.base}/requests/${r.id}/lines`).send({ itemId: chalk, quantity: '1', expectedUpdatedAt: r.updatedAt }).expect(400);
    });
  });

  describe('departments', () => {
    it('are optional, and only ever the requester’s own active ones', async () => {
      const w = await world();
      const [mine, theirs, closed] = [await w.department('Science'), await w.department('Sports', false), await w.department('Closed')];
      await prisma.staffDepartment.update({ where: { id: closed }, data: { status: 'INACTIVE' } });
      const other = await world('Other');
      const foreign = await other.department('Foreign');
      expect((await w.c.get(`${w.base}/request-options`).expect(200)).body.departments).toEqual([{ id: mine, name: 'Science' }]);
      for (const departmentId of [theirs, closed, foreign]) await w.c.post(`${w.base}/requests`).send({ reason: 'x y', departmentId }).expect(400);
      const r = await w.draft({ departmentId: mine });
      expect(r.department).toMatchObject({ id: mine });
      await w.c.patch(`${w.base}/requests/${r.id}`).send({ departmentId: theirs, expectedUpdatedAt: r.updatedAt }).expect(400);
      expect((await w.draft()).department).toBeNull();
    });

    it('are checked again at submission', async () => {
      const w = await world();
      await w.workflow();
      const departmentId = await w.department();
      const r = await w.add(await w.draft({ departmentId }));
      await prisma.staffDepartmentMember.deleteMany({ where: { departmentId } });
      const refused = await w.submit(r).expect(400);
      expect(refused.body.message[0]).toMatch(/^departmentId: /);
      // The database says the same to anything that skips the check.
      const versionId = (await prisma.procurementWorkflowVersion.findFirstOrThrow({ where: { schoolId: w.id } })).id;
      await expect(prisma.procurementRequest.update({ where: { id: r.id }, data: { status: 'SUBMITTED', workflowVersionId: versionId, currentLevel: 1, submittedAt: new Date() } })).rejects.toThrow(/does not belong to the department/);
    });
  });

  describe('who may', () => {
    it('raise requests only with an active, linked staff record, administrators included', async () => {
      const w = await world();
      const unlinked = await w.requester([CREATE, READ_OWN], false);
      for (const client of [unlinked.client, w.admin]) {
        expect((await client.post(`${w.base}/requests`).send({ reason: 'Please' }).expect(403)).body.code).toBe('REQUESTER_NOT_ELIGIBLE');
        expect((await client.get(`${w.base}/request-options`).expect(200)).body).toMatchObject({ eligible: false, message: expect.stringMatching(/staff record/) });
      }
      const r = await w.add(await w.draft());
      await prisma.staff.update({ where: { id: w.me.staffId }, data: { status: 'INACTIVE' } });
      await w.c.post(`${w.base}/requests`).send({ reason: 'Please' }).expect(403);
      await w.c.patch(`${w.base}/requests/${r.id}`).send({ reason: 'New', expectedUpdatedAt: r.updatedAt }).expect(403);
      await w.submit(r).expect(403);
      // Closing one's own draft remains possible.
      await w.c.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: r.updatedAt }).expect(200);
    });

    it('not act without the permission', async () => {
      const w = await world();
      const r = await w.add(await w.draft());
      const looker = await w.requester([READ_OWN]);
      const stamp = { expectedUpdatedAt: r.updatedAt };
      await looker.client.get(`${w.base}/requests`).expect(200);
      await looker.client.get(`${w.base}/request-options`).expect(403);
      await looker.client.post(`${w.base}/requests`).send({ reason: 'Please' }).expect(403);
      await looker.client.patch(`${w.base}/requests/${r.id}`).send({ reason: 'New', ...stamp }).expect(403);
      await looker.client.post(`${w.base}/requests/${r.id}/lines`).send({ description: 'Pen', unit: 'each', quantity: '1', ...stamp }).expect(403);
      await looker.client.post(`${w.base}/requests/${r.id}/submit`).send(stamp).expect(403);
      await looker.client.post(`${w.base}/requests/${r.id}/cancel`).send(stamp).expect(403);
      await looker.client.get(`${w.base}/school-requests`).expect(403);
      const nobody = await w.requester([`${P}catalogue.read`]);
      await nobody.client.get(`${w.base}/requests`).expect(403);
    });

    it('touch only their own requests, and see others only with requests.read', async () => {
      const w = await world();
      const r = await w.add(await w.draft());
      const colleague = await w.requester([CREATE, READ_OWN]);
      const stamp = { expectedUpdatedAt: r.updatedAt };
      expect((await colleague.client.get(`${w.base}/requests`).expect(200)).body.items).toEqual([]);
      await colleague.client.get(`${w.base}/requests/${r.id}`).expect(404);
      await colleague.client.patch(`${w.base}/requests/${r.id}`).send({ reason: 'Mine now', ...stamp }).expect(404);
      await colleague.client.post(`${w.base}/requests/${r.id}/lines`).send({ description: 'Pen', unit: 'each', quantity: '1', ...stamp }).expect(404);
      await colleague.client.patch(`${w.base}/requests/${r.id}/lines/${r.lines[0].id}`).send({ quantity: '9', ...stamp }).expect(404);
      await colleague.client.delete(`${w.base}/requests/${r.id}/lines/${r.lines[0].id}`).query(stamp).expect(404);
      await colleague.client.post(`${w.base}/requests/${r.id}/submit`).send(stamp).expect(404);
      await colleague.client.post(`${w.base}/requests/${r.id}/cancel`).send(stamp).expect(404);
      const overseer = await w.requester([READ_ALL], false);
      expect((await overseer.client.get(`${w.base}/requests/${r.id}`).expect(200)).body).toMatchObject({ reference: 'PR-0001', mine: false });
    });

    it('not reach another school’s requests', async () => {
      const [mine, theirs] = [await world('Mine'), await world('Theirs')];
      const foreign = await theirs.add(await theirs.draft());
      await mine.c.get(`${mine.base}/requests/${foreign.id}`).expect(404);
      await mine.admin.get(`${mine.base}/requests/${foreign.id}`).expect(404);
      await mine.c.post(`${mine.base}/requests/${foreign.id}/cancel`).send({ expectedUpdatedAt: foreign.updatedAt }).expect(404);
      await mine.c.get(`${theirs.base}/requests`).expect(404);
      const chalk = await theirs.item();
      const r = await mine.draft();
      await mine.c.post(`${mine.base}/requests/${r.id}/lines`).send({ itemId: chalk, quantity: '1', expectedUpdatedAt: r.updatedAt }).expect(400);
      // Numbers are each school's own.
      expect([r.reference, foreign.reference]).toEqual(['PR-0001', 'PR-0001']);
    });
  });

  describe('listing', () => {
    it('shows the requester’s own, newest first, by status, reason or reference', async () => {
      const w = await world();
      await w.draft({ reason: 'Chalk for class one' });
      const second = await w.draft({ reason: 'Footballs' });
      await w.c.post(`${w.base}/requests/${second.id}/cancel`).send({ expectedUpdatedAt: second.updatedAt }).expect(200);
      const list = async (query = '') => (await w.c.get(`${w.base}/requests?${query}`).expect(200)).body.items.map((i: Body) => i.reference);
      expect(await list()).toEqual(['PR-0002', 'PR-0001']);
      expect(await list('status=CANCELLED')).toEqual(['PR-0002']);
      expect(await list('search=chalk')).toEqual(['PR-0001']);
      expect(await list('search=PR-0002')).toEqual(['PR-0002']);
      expect((await w.c.get(`${w.base}/requests?pageSize=1&page=2`).expect(200)).body).toMatchObject({ total: 2, items: [{ reference: 'PR-0001' }] });
    });
  });

  describe('submission', () => {
    it('pins the active workflow at its first level, freezes the request and records it', async () => {
      const w = await world();
      const versionId = await w.workflow(2);
      const chalk = await w.item();
      const draft = await w.add(await w.draft({ neededBy: '2027-03-01' }), { itemId: chalk, quantity: '2', estimatedUnitCost: '10' });
      const sent = (await w.submit(draft).expect(200)).body as Body;
      expect(sent).toMatchObject({ status: 'SUBMITTED', reference: draft.reference, approval: { level: 1, levels: 2 } });
      expect(sent.submittedAt).not.toBeNull();
      expect((await prisma.procurementRequest.findUniqueOrThrow({ where: { id: sent.id } })).workflowVersionId).toBe(versionId);

      // A later workflow, a deactivated item and a renamed one change nothing about it.
      await w.workflow(1);
      await w.admin.patch(`${w.base}/items/${chalk}`).send({ name: 'Renamed', status: 'INACTIVE' }).expect(200);
      await w.admin.patch(`${w.base}/categories/${w.categoryId}`).send({ status: 'INACTIVE' }).expect(200);
      expect(await w.read(sent.id)).toMatchObject({ approval: { level: 1, levels: 2 }, lines: [{ description: 'Chalk', unavailable: null }] });
      await w.admin.delete(`${w.base}/items/${chalk}`).expect(409);

      const stamp = { expectedUpdatedAt: sent.updatedAt };
      for (const attempt of [
        w.c.patch(`${w.base}/requests/${sent.id}`).send({ reason: 'Changed', ...stamp }),
        w.c.post(`${w.base}/requests/${sent.id}/lines`).send({ description: 'Pen', unit: 'each', quantity: '1', ...stamp }),
        w.c.delete(`${w.base}/requests/${sent.id}/lines/${sent.lines[0].id}`).query(stamp),
        w.submit(sent),
      ]) expect((await attempt.expect(409)).body.code).toBe('REQUEST_NOT_DRAFT');
      await expect(prisma.procurementRequest.update({ where: { id: sent.id }, data: { reason: 'Changed' } })).rejects.toThrow(/cannot be changed/);
      await expect(prisma.procurementRequestLine.deleteMany({ where: { requestId: sent.id } })).rejects.toThrow(/cannot be changed/);
      expect((await events(w.id)).at(-1)).toMatchObject({ type: 'PROCUREMENT_REQUEST_SUBMITTED', action: 'submitted', reference: 'PR-0001', actorUserId: w.me.user.id });
    });

    it('needs a line, an approval workflow and somebody else who may approve', async () => {
      const w = await world();
      const empty = await w.draft();
      expect((await w.submit(empty).expect(409)).body.code).toBe('NO_LINES');
      const r = await w.add(empty);
      expect((await w.submit(r).expect(409)).body.code).toBe('NO_ACTIVE_WORKFLOW');
      await w.workflow();
      await prisma.schoolRolePermission.deleteMany({ where: { schoolId: w.id, permission: APPROVE } });
      // The requester holding it does not count.
      const roles = await prisma.schoolRoleAssignment.findMany({ where: { membershipId: w.me.membership.id } });
      await prisma.schoolRolePermission.create({ data: { schoolId: w.id, schoolRoleId: roles[0].schoolRoleId, permission: APPROVE } });
      expect((await w.submit(r).expect(409)).body.code).toBe('NO_INDEPENDENT_APPROVER');
      expect((await w.read(r.id)).status).toBe('DRAFT');
      await w.requester([APPROVE], false);
      await w.submit(r).expect(200);
    });

    it('is refused while a chosen item or its category is inactive, until the line is replaced', async () => {
      const w = await world();
      await w.workflow();
      const [chalk, pens] = [await w.item('Chalk'), await w.item('Pens')];
      let r = await w.add(await w.draft(), { itemId: chalk, quantity: '1' });
      r = await w.add(r, { itemId: pens, quantity: '1' });
      await w.admin.patch(`${w.base}/items/${pens}`).send({ status: 'INACTIVE' }).expect(200);
      expect((await w.read(r.id)).lines.map((l) => l.unavailable)).toEqual([null, expect.stringMatching(/no longer active/)]);
      const refused = (await w.submit(r).expect(409)).body;
      expect(refused).toMatchObject({ code: 'ITEM_UNAVAILABLE', lineIds: [r.lines[1].id], message: expect.stringContaining('Pens') });

      await w.admin.patch(`${w.base}/categories/${w.categoryId}`).send({ status: 'INACTIVE' }).expect(200);
      expect((await w.submit(r).expect(409)).body.lineIds).toHaveLength(2);
      const versionId = (await prisma.procurementWorkflowVersion.findFirstOrThrow({ where: { schoolId: w.id } })).id;
      await expect(prisma.procurementRequest.update({ where: { id: r.id }, data: { status: 'SUBMITTED', workflowVersionId: versionId, currentLevel: 1, submittedAt: new Date() } })).rejects.toThrow(/not available/);

      await w.admin.patch(`${w.base}/categories/${w.categoryId}`).send({ status: 'ACTIVE' }).expect(200);
      r = (await w.c.delete(`${w.base}/requests/${r.id}/lines/${r.lines[1].id}`).query({ expectedUpdatedAt: r.updatedAt }).expect(200)).body;
      await w.submit(r).expect(200);
    });

    it('refuses a date that has since passed', async () => {
      const w = await world();
      await w.workflow();
      const r = await w.add(await w.draft());
      await prisma.procurementRequest.update({ where: { id: r.id }, data: { neededBy: new Date('2020-01-01T00:00:00Z'), updatedAt: new Date(r.updatedAt) } });
      expect((await w.submit(r).expect(400)).body.message[0]).toMatch(/^neededBy: /);
    });

    it('happens once when asked many times at the same moment', async () => {
      const w = await world();
      await w.workflow();
      const r = await w.add(await w.draft());
      const results = await Promise.all(Array.from({ length: 5 }, () => w.submit(r)));
      expect(results.map((x) => x.status).sort((a, b) => a - b)).toEqual([200, 409, 409, 409, 409]);
      expect((await events(w.id)).filter((e) => e.action === 'submitted')).toHaveLength(1);
    });

    it('and cancellation at the same moment leave one outcome', async () => {
      const w = await world();
      await w.workflow();
      const r = await w.add(await w.draft());
      const [sent, cancelled] = await Promise.all([w.submit(r), w.c.post(`${w.base}/requests/${r.id}/cancel`).send({ expectedUpdatedAt: r.updatedAt })]);
      expect([sent.status, cancelled.status].sort((a, b) => a - b)).toEqual([200, 409]);
    });

    it('waits for a deactivation under way and then refuses, even past the API’s checks', async () => {
      const w = await world();
      const versionId = await w.workflow();
      const chalk = await w.item();
      const r = await w.add(await w.draft(), { itemId: chalk, quantity: '1' });
      const other = await connectMigrator();
      try {
        await other.query('BEGIN');
        await other.query(`UPDATE procurement_categories SET status = 'INACTIVE' WHERE id = $1`, [w.categoryId]);
        const sent = prisma.procurementRequest.update({ where: { id: r.id }, data: { status: 'SUBMITTED', workflowVersionId: versionId, currentLevel: 1, submittedAt: new Date() } }).then(() => 'accepted', (e: Error) => e.message);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await other.query('COMMIT');
        expect(await sent).toMatch(/not available/);
      } finally {
        await other.end();
      }
    });

    it('is refused by the database for an inactive account', async () => {
      const w = await world();
      const versionId = await w.workflow();
      const r = await w.add(await w.draft());
      await prisma.user.update({ where: { id: w.me.user.id }, data: { status: 'DEACTIVATED' } });
      await expect(prisma.procurementRequest.update({ where: { id: r.id }, data: { status: 'SUBMITTED', workflowVersionId: versionId, currentLevel: 1, submittedAt: new Date() } })).rejects.toThrow(/account is not active|active staff/);
    });
  });
});
