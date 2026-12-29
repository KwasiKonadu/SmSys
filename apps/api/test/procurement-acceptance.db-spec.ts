import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { unzipSync } from 'fflate';
import { ExportService } from '../src/data/export/export.service.js';
import { FanOutService } from '../src/notifications/fanout.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { dataWorld } from './support/data-world.js';
import { as } from './support/onboarding.js';
import { connectMigrator, createTestApp, login, truncateAll } from './support/test-app.js';

/** Every procurement route against every permission on its own, and against another school's identifiers. */

const P = 'school.procurement.';
const PERMISSIONS = [
  `${P}requests.create`, `${P}requests.read_own`, `${P}requests.read`, `${P}requests.review`, `${P}requests.approve`, `${P}requests.reject`,
  `${P}catalogue.read`, `${P}catalogue.manage`, `${P}workflows.manage`, 'school.reports.export', 'school.notifications.history.read',
] as const;
const short = (p: string) => p.replace(P, '').replace('school.', '');

const SEE = ['requests.read', 'requests.approve', 'requests.reject'];
const NOBODY = '00000000-0000-7000-8000-000000000000';
const AT = '2026-01-01T00:00:00.000Z';

describe('Procurement acceptance: permissions, identifiers and numbering', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let d: ReturnType<typeof dataWorld>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    migrator = await connectMigrator();
    d = dataWorld(app);
    await truncateAll(migrator);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  async function world(name: string) {
    const school = await d.world(name);
    const root = school.base;
    const base = `${root}/procurement`;
    const admin = school.admin.client;
    const member = async (permissions: string[], staff?: string) => {
      const made = await d.member(school.id, ['school.profile.read', ...permissions]);
      if (staff) await prisma.staff.create({ data: { schoolId: school.id, firstName: staff, lastName: 'Mensah', userId: made.user.id } });
      return made;
    };
    const requester = await member([`${P}requests.create`, `${P}requests.read_own`], 'Ama');
    const category = (await admin.post(`${base}/categories`).send({ name: 'Lab' }).expect(201)).body.id as string;
    const item = (await admin.post(`${base}/items`).send({ name: 'Microscope', unit: 'each', categoryId: category }).expect(201)).body.id as string;
    const draft = (await admin.put(`${base}/approval-workflow/draft`).send({ levels: [{ name: 'Head' }], basedOn: null }).expect(200)).body.draft.id as string;
    await admin.post(`${base}/approval-workflow/draft/activate`).send({ versionId: draft }).expect(200);
    let r = (await requester.client.post(`${base}/requests`).send({ reason: 'Secret purpose' }).expect(201)).body as { id: string; updatedAt: string; lines: { id: string }[] };
    r = (await requester.client.post(`${base}/requests/${r.id}/lines`).send({ description: 'Beaker', unit: 'each', quantity: '1', expectedUpdatedAt: r.updatedAt }).expect(201)).body;
    r = (await requester.client.post(`${base}/requests/${r.id}/submit`).send({ expectedUpdatedAt: r.updatedAt }).expect(200)).body;
    return { ...school, root, base, admin, member, requester, category, item, version: draft, request: r.id, line: r.lines[0].id };
  }

  let w: Awaited<ReturnType<typeof world>>;
  let other: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => {
    w = await world('Bright Academy');
    other = await world('Other School');
  }, 180_000);

  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** Every procurement route, with the permissions any one of which opens it. */
  const routes = (): [Method, string, string[], object?][] => {
    const request = `/requests/${w.request}`;
    const stamp = { expectedUpdatedAt: AT };
    return [
      ['get', '/request-options', ['requests.create']],
      ['get', '/requests', ['requests.read_own']],
      ['get', request, ['requests.read_own', ...SEE]],
      ['get', '/school-requests', SEE],
      ['get', `${request}/notifications`, ['notifications.history.read']],
      ['post', `${request}/approve`, ['requests.approve'], { level: 9 }],
      ['post', `${request}/reject`, ['requests.reject'], { level: 9, comment: 'No' }],
      ['post', '/requests', ['requests.create'], { reason: 'x' }],
      ['patch', request, ['requests.create'], stamp],
      ['post', `${request}/lines`, ['requests.create'], { quantity: '1', ...stamp }],
      ['patch', `${request}/lines/${w.line}`, ['requests.create'], stamp],
      ['delete', `${request}/lines/${w.line}?expectedUpdatedAt=${AT}`, ['requests.create']],
      ['post', `${request}/cancel`, ['requests.create'], stamp],
      ['post', `${request}/submit`, ['requests.create'], stamp],
      ['get', '/categories', ['catalogue.read']],
      ['post', '/categories', ['catalogue.manage'], { name: 'New' }],
      ['patch', `/categories/${NOBODY}`, ['catalogue.manage'], stamp],
      ['delete', `/categories/${NOBODY}`, ['catalogue.manage']],
      ['get', '/units', ['catalogue.read']],
      ['get', '/items', ['catalogue.read']],
      ['post', '/items', ['catalogue.manage'], {}],
      ['get', `/items/${w.item}`, ['catalogue.read']],
      ['patch', `/items/${NOBODY}`, ['catalogue.manage'], stamp],
      ['delete', `/items/${NOBODY}`, ['catalogue.manage']],
      ['get', `/items/${w.item}/image`, ['catalogue.read']],
      ['put', `/items/${NOBODY}/image`, ['catalogue.manage']],
      ['delete', `/items/${NOBODY}/image`, ['catalogue.manage']],
      ['get', '/approval-workflow', ['workflows.manage']],
      ['put', '/approval-workflow/draft', ['workflows.manage'], {}],
      ['delete', `/approval-workflow/draft?versionId=${NOBODY}`, ['workflows.manage']],
      ['post', '/approval-workflow/draft/activate', ['workflows.manage'], { versionId: NOBODY }],
      ['get', '/dashboard', ['requests.read_own', ...SEE]],
    ];
  };

  it.each(PERMISSIONS)('lets %s open its own routes and no others', async (permission) => {
    const who = await w.member([permission]);
    for (const [method, path, opens, body] of routes()) {
      const response = await who.client[method](`${w.base}${path}`).send(body);
      const label = `${short(permission)} ${method} ${path}`;
      // Past the permission check an answer may still be "not found" or "not valid"; refused outright is 403.
      if (opens.includes(short(permission))) {
        // Seeing others' requests is a further question, asked after the route's own permission.
        const own403 = path.endsWith('/notifications');
        // Raising a request also needs a staff record, which this account does not have.
        if (!own403 && response.body.code !== 'REQUESTER_NOT_ELIGIBLE') expect(response.status, label).not.toBe(403);
      } else expect(response.status, label).toBe(403);
    }
    const reports = await who.client.get(`${w.root}/reporting/reports/procurement-requests/results`);
    expect(reports.status).toBe(SEE.includes(short(permission)) ? 200 : 403);
    await who.client.post(`${w.root}/reporting/reports/procurement-requests/exports`).send({ format: 'CSV' }).expect(403);
  });

  it('shows another requester’s request, and what was sent about it, only to those who may see all', async () => {
    const colleague = await w.member([`${P}requests.create`, `${P}requests.read_own`, 'school.notifications.history.read'], 'Kofi');
    await colleague.client.get(`${w.base}/requests/${w.request}`).expect(404);
    await colleague.client.get(`${w.base}/requests/${w.request}/notifications`).expect(404);
    await colleague.client.post(`${w.base}/requests/${w.request}/cancel`).send({ expectedUpdatedAt: AT }).expect(404);
    const watcher = await w.member(['school.notifications.history.read']);
    await watcher.client.get(`${w.base}/requests/${w.request}/notifications`).expect(404);
  });

  it('closes the message history of one’s own request with access to requests', async () => {
    const own = await w.member([`${P}requests.create`, `${P}requests.read_own`, 'school.notifications.history.read'], 'Yaa');
    const made = (await own.client.post(`${w.base}/requests`).send({ reason: 'Mine' }).expect(201)).body as { id: string };
    await own.client.get(`${w.base}/requests/${made.id}/notifications`).expect(200);
    await prisma.schoolRolePermission.deleteMany({ where: { permission: { startsWith: P }, schoolRole: { assignments: { some: { membershipId: own.membership.id } } } } });
    await own.client.get(`${w.base}/requests/${made.id}`).expect(403);
    await own.client.get(`${w.base}/requests/${made.id}/notifications`).expect(404);
  });

  it('finds nothing by another school’s identifiers, through either school’s address', async () => {
    const intruder = await other.member(PERMISSIONS.filter((p) => p !== `${P}workflows.manage`), 'Esi');
    const all = [...PERMISSIONS];
    const insider = await other.member(all);
    for (const [method, path, , body] of routes()) {
      if (path === '/requests' || !/[0-9a-f-]{36}/.test(path) || path.includes(NOBODY)) continue;
      // Their school in the address: they are not a member of it.
      await intruder.client[method](`${w.base}${path}`).send(body).expect(404);
      // Their own school in the address, with the other school's identifiers: nothing there.
      const mine = await insider.client[method](`${other.base}${path}`).send(body);
      expect([404, 400], `${method} ${path} ${JSON.stringify(mine.body)}`).toContain(mine.status);
      expect(JSON.stringify(mine.body)).not.toContain('Secret purpose');
    }
    // Nor can they be referred to in one's own records.
    const requester = other.requester.client;
    const made = (await requester.post(`${other.base}/requests`).send({ reason: 'Mine' }).expect(201)).body as { id: string; updatedAt: string };
    await requester.post(`${other.base}/requests/${made.id}/lines`).send({ itemId: w.item, quantity: '1', expectedUpdatedAt: made.updatedAt }).expect(400);
    await requester.patch(`${other.base}/requests/${made.id}`).send({ departmentId: NOBODY, expectedUpdatedAt: made.updatedAt }).expect(400);
    await insider.client.post(`${other.base}/items`).send({ name: 'Borrowed', unit: 'each', categoryId: w.category }).expect(400);
    await insider.client.get(`${other.base}/school-requests?search=Secret`).expect(200).expect((r) => expect(r.body.items.every((i: { id: string }) => i.id !== w.request)).toBe(true));
  });

  it('numbers requests raised at the same moment without a gap or a repeat, school by school', async () => {
    const clients = [w.requester.client, as(app, await login(app, w.requester.user.email))];
    const raise = (base: string, client: typeof clients[number]) => client.post(`${base}/requests`).send({ reason: 'Together' }).expect(201);
    const before = await prisma.procurementRequest.count({ where: { schoolId: w.id } });
    const made = await Promise.all(Array.from({ length: 20 }, (_, i) => raise(w.base, clients[i % 2])));
    const numbers = made.map((r) => Number((r.body as { reference: string }).reference.slice(3))).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => before + i + 1));
  });

  it('carries a request from draft to approval, whatever becomes of the catalogue meanwhile', async () => {
    const s = await world('Journey');
    const approver = await s.member([`${P}requests.approve`, 'school.reports.export']);
    const bursar = await s.member([`${P}requests.approve`]);
    const levels = [{ name: 'Bursar' }, { name: 'Head' }];
    const current = (await s.admin.get(`${s.base}/approval-workflow`).expect(200)).body as { draft: { id: string } | null };
    const next = (await s.admin.put(`${s.base}/approval-workflow/draft`).send({ levels, basedOn: current.draft?.id ?? null }).expect(200)).body.draft.id as string;
    await s.admin.post(`${s.base}/approval-workflow/draft/activate`).send({ versionId: next }).expect(200);

    interface Body { id: string; reference: string; status: string; updatedAt: string; workflowVersion: number; lines: { id: string; description: string }[]; history: { action: string }[] }
    const c = s.requester.client;
    const send = async (method: 'post' | 'patch', path: string, body: object, status: number) => (await c[method](`${s.base}${path}`).send(body).expect(status)).body as Body;
    let r = await send('post', '/requests', { reason: 'Science week' }, 201);
    r = await send('post', `/requests/${r.id}/lines`, { itemId: s.item, quantity: '2', estimatedUnitCost: '100.10', expectedUpdatedAt: r.updatedAt }, 201);
    r = await send('post', `/requests/${r.id}/lines`, { description: 'Chalk', unit: 'box', quantity: '1', expectedUpdatedAt: r.updatedAt }, 201);
    r = await send('patch', `/requests/${r.id}/lines/${r.lines[1].id}`, { quantity: '3', estimatedUnitCost: '0.05', expectedUpdatedAt: r.updatedAt }, 200);
    r = await send('post', `/requests/${r.id}/submit`, { expectedUpdatedAt: r.updatedAt }, 200);
    expect(r).toMatchObject({ status: 'SUBMITTED', workflowVersion: 2 });
    await send('patch', `/requests/${r.id}`, { reason: 'Changed', expectedUpdatedAt: r.updatedAt }, 409);

    // Switched off after submission: the request stands as it was worded and is still decided.
    const item = (await s.admin.get(`${s.base}/items/${s.item}`).expect(200)).body as { updatedAt: string };
    await s.admin.patch(`${s.base}/items/${s.item}`).send({ status: 'INACTIVE', name: 'Renamed', expectedUpdatedAt: item.updatedAt }).expect(200);
    const category = ((await s.admin.get(`${s.base}/categories`).expect(200)).body.items as { id: string; updatedAt: string }[])[0];
    await s.admin.patch(`${s.base}/categories/${category.id}`).send({ status: 'INACTIVE', expectedUpdatedAt: category.updatedAt }).expect(200);

    // Many answers to one level at once, from two people: one decision, one record, one round of messages.
    const race = async (level: number) => {
      const answers = await Promise.all([approver, bursar, approver, bursar].map((who) => who.client.post(`${s.base}/requests/${r.id}/approve`).send({ level })));
      expect(answers.map((a) => a.status).sort((a, b) => a - b)).toEqual([200, 409, 409, 409]);
    };
    await race(1);
    await race(2);
    // The same approver may take more than one level; here whoever wins does.
    const done = (await c.get(`${s.base}/requests/${r.id}`).expect(200)).body as Body;
    expect(done.status).toBe('APPROVED');
    expect(done.lines.map((l) => l.description)).toEqual(['Microscope', 'Chalk']);
    expect(done.history.map((h) => h.action)).toEqual(['created', 'line_added', 'line_added', 'line_changed', 'submitted', 'approved', 'approved']);
    expect(await prisma.procurementDecision.count({ where: { requestId: r.id } })).toBe(2);
    const events = await prisma.notificationEvent.findMany({ where: { schoolId: s.id, dedupeKey: { contains: r.id } } });
    expect(events.map((e) => e.type).sort()).toEqual(['procurement.approved', 'procurement.awaiting_approval', 'procurement.awaiting_approval', 'procurement.level_approved']);
    const fanOut = app.get(FanOutService);
    while (await fanOut.next());
    const told = await prisma.notification.groupBy({ by: ['eventId', 'recipientRefId'], where: { schoolId: s.id }, _count: true });
    expect(told.every((t) => t._count === 1)).toBe(true);

    const job = (await approver.client.post(`${s.root}/reporting/reports/procurement-requests/exports`).send({ format: 'XLSX', filters: { requestStatus: 'APPROVED' } }).expect(201)).body as { id: string };
    const exporter = app.get(ExportService);
    while (await exporter.next());
    const file = (await approver.client.get(`${s.root}/reporting/exports/${job.id}/file`).buffer(true).parse((res, end) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => end(null, Buffer.concat(chunks)));
    }).expect(200)).body as Buffer;
    const sheet = new TextDecoder().decode(unzipSync(new Uint8Array(file))['xl/worksheets/sheet1.xml']);
    for (const value of ['Journey', done.reference, 'Ama Mensah', '200.35', 'Approved']) expect(sheet).toContain(value);
    expect(sheet).not.toContain('<f>');
    expect(sheet).not.toContain(r.id);
  });

  it('keeps the records matching the answer when access is lost while a decision is being made', async () => {
    const s = await world('Revoked');
    for (let attempt = 0; attempt < 5; attempt++) {
      const approver = await s.member([`${P}requests.approve`]);
      const [answer] = await Promise.all([
        approver.client.post(`${s.base}/requests/${s.request}/approve`).send({ level: 1 }),
        prisma.schoolMembership.update({ where: { id: approver.membership.id }, data: { status: 'SUSPENDED' } }),
      ]);
      expect([200, 403, 404]).toContain(answer.status);
      const decisions = await prisma.procurementDecision.findMany({ where: { requestId: s.request } });
      if (answer.status === 200) {
        // One level, so that was the end of it.
        expect(decisions).toHaveLength(1);
        return;
      }
      expect(decisions).toHaveLength(0);
    }
  });
});
