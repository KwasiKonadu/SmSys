import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { ExportService } from '../src/data/export/export.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

const P = 'school.procurement.';
const CREATE = `${P}requests.create`;
const READ_OWN = `${P}requests.read_own`;
const READ_ALL = `${P}requests.read`;
const APPROVE = `${P}requests.approve`;
const REJECT = `${P}requests.reject`;
const EXPORT = 'school.reports.export';

const REPORTS = ['procurement-requests', 'procurement-status', 'procurement-pending', 'procurement-approvals', 'procurement-value', 'procurement-requesters'];

interface Result { rows: Record<string, string | number | null>[]; total: number; summary: { label: string; value: string | number | null }[] }
interface Money { currency: string; value: string }
interface Overview {
  scope: 'school' | 'own';
  counts: { total: number; draft: number; awaiting: number; blocked: number; approved: number; rejected: number; cancelled: number };
  awaitingMyDecision: number | null;
  completedApprovals: number;
  byLevel: { level: number; name: string; requests: number }[];
  performance: { level: number; decisions: number; averageHours: string }[];
  values: Record<'submitted' | 'awaiting' | 'approved' | 'rejected' | 'cancelled', Money[]>;
  overTime: { month: string; requests: number }[];
  byDepartment: { department: string; requests: number }[];
  recent: Record<'submitted' | 'approved' | 'rejected' | 'cancelled' | 'blocked', { reference: string }[]>;
  filterInfo: { key: string; options?: { value: string; label: string }[] }[];
}

describe('Procurement dashboard, reports and exports', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let exporter: ExportService;
  let d: ReturnType<typeof dataWorld>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    exporter = app.get(ExportService);
    migrator = await connectMigrator();
    d = dataWorld(app);
    await truncateAll(migrator);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  /**
   * Ama (Science department) and Kofi ask for things through a two-level workflow:
   * PR-0001 Ama, approved: 2 x 100.10 (catalogue, Lab category) and 1 x 0.05 (not in the catalogue), urgent.
   * PR-0002 Ama, rejected at level 2: 50.00.
   * PR-0003 Kofi, awaiting level 2: 3 x 10.00.
   * PR-0004 Kofi, awaiting level 1: 7.00.
   * PR-0005 Ama, cancelled draft: 5.00.
   * PR-0006 Kofi, draft with no estimate, wording that a spreadsheet would run.
   */
  async function world(name = 'Bright Academy') {
    const school = await d.world(name);
    const root = school.base;
    const base = `${root}/procurement`;
    const admin = school.admin.client;
    await prisma.schoolRolePermission.deleteMany({ where: { schoolId: school.id, permission: { in: [APPROVE, REJECT] } } });
    const member = async (permissions: string[], staff?: string) => {
      const made = await d.member(school.id, ['school.profile.read', ...permissions]);
      let staffId: string | undefined;
      if (staff) {
        const [firstName, lastName] = staff.split(' ');
        staffId = (await prisma.staff.create({ data: { schoolId: school.id, firstName, lastName, userId: made.user.id } })).id;
      }
      return { ...made, staffId: staffId! };
    };
    const ama = await member([CREATE, READ_OWN], 'Ama Mensah');
    const kofi = await member([CREATE, READ_OWN], 'Kofi Boateng');
    const approver = await member([APPROVE, EXPORT]);
    const rejecter = await member([REJECT]);
    const science = await prisma.staffDepartment.create({ data: { schoolId: school.id, name: 'Science', nameKey: 'science', members: { create: { staffId: ama.staffId } } } });
    const category = (await admin.post(`${base}/categories`).send({ name: 'Lab' }).expect(201)).body as { id: string };
    const item = (await admin.post(`${base}/items`).send({ name: 'Microscope', unit: 'each', categoryId: category.id }).expect(201)).body as { id: string };

    const current = (await admin.get(`${base}/approval-workflow`).expect(200)).body as { draft: { id: string } | null };
    const made = (await admin.put(`${base}/approval-workflow/draft`).send({ levels: [{ name: 'Bursar' }, { name: 'Head' }], basedOn: current.draft?.id ?? null }).expect(200)).body.draft as { id: string };
    await admin.post(`${base}/approval-workflow/draft/activate`).send({ versionId: made.id }).expect(200);

    interface Made { id: string; updatedAt: string }
    const request = async (who: typeof ama, lines: object[], extra: object = {}) => {
      let r = (await who.client.post(`${base}/requests`).send({ reason: 'Term supplies', ...extra }).expect(201)).body as Made;
      for (const line of lines) r = (await who.client.post(`${base}/requests/${r.id}/lines`).send({ ...line, expectedUpdatedAt: r.updatedAt }).expect(201)).body as Made;
      return r;
    };
    const line = (description: string, estimatedUnitCost?: string, quantity = '1') => ({ description, unit: 'each', quantity, estimatedUnitCost });
    const submit = async (who: typeof ama, r: Made) => (await who.client.post(`${base}/requests/${r.id}/submit`).send({ expectedUpdatedAt: r.updatedAt }).expect(200)).body as Made;
    const approve = (r: Made, level: number) => approver.client.post(`${base}/requests/${r.id}/approve`).send({ level }).expect(200);

    const one = await submit(ama, await request(ama, [{ itemId: item.id, quantity: '2', estimatedUnitCost: '100.10' }, line('Chalk', '0.05')], { priority: 'URGENT', departmentId: science.id }));
    await approve(one, 1);
    await approve(one, 2);
    const two = await submit(ama, await request(ama, [line('Ball', '50')]));
    await approve(two, 1);
    await rejecter.client.post(`${base}/requests/${two.id}/reject`).send({ level: 2, comment: 'No' }).expect(200);
    const three = await submit(kofi, await request(kofi, [line('Ruler', '10', '3')], { priority: 'HIGH' }));
    await approve(three, 1);
    const four = await submit(kofi, await request(kofi, [line('Glue', '7')]));
    const five = await request(ama, [line('Tape', '5')]);
    await ama.client.post(`${base}/requests/${five.id}/cancel`).send({ expectedUpdatedAt: five.updatedAt }).expect(200);
    const six = await request(kofi, [line('=cmd|calc')], { reason: '@SUM(A1)' });

    const run = async (key: string, query: Record<string, string | number> = {}, who = approver) => (await who.client.get(`${root}/reporting/reports/${key}/results`).query(query).expect(200)).body as Result;
    const overview = async (query: Record<string, string | number> = {}, who = approver) => (await who.client.get(`${base}/dashboard`).query(query).expect(200)).body as Overview;
    const file = async (key: string, body: object = {}, who = approver) => {
      const job = (await who.client.post(`${root}/reporting/reports/${key}/exports`).send({ format: 'CSV', ...body }).expect(201)).body as { id: string };
      while (await exporter.next());
      const bytes = (await who.client.get(`${root}/reporting/exports/${job.id}/file`).buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      }).expect(200)).body as Buffer;
      return { id: job.id, text: bytes.toString('utf8'), lines: bytes.toString('utf8').replace('\uFEFF', '').trim().split('\r\n') };
    };
    return { ...school, root, base, admin, member, ama, kofi, approver, rejecter, science, category, ids: { one, two, three, four, five, six }, run, overview, file };
  }
  type World = Awaited<ReturnType<typeof world>>;

  let w: World;
  let other: World;
  beforeAll(async () => {
    w = await world();
    other = await world('Other School');
  }, 180_000);

  const metric = (r: Result, label: string) => r.summary.find((m) => m.label === label)?.value;
  const money = (values: Money[]) => values.find((v) => v.currency)?.value ?? '0.00';
  const column = (r: Result, key: string) => r.rows.map((row) => row[key]);

  it('counts requests by status and totals their estimates exactly', async () => {
    const seen = await w.overview();
    expect(seen.scope).toBe('school');
    expect(seen.counts).toEqual({ total: 6, draft: 1, awaiting: 2, blocked: 0, approved: 1, rejected: 1, cancelled: 1 });
    expect(seen.awaitingMyDecision).toBe(2);
    expect(seen.completedApprovals).toBe(4);
    expect(seen.byLevel).toEqual([{ level: 1, name: 'Bursar', requests: 1 }, { level: 2, name: 'Head', requests: 1 }]);
    expect(Object.fromEntries(Object.entries(seen.values).map(([k, v]) => [k, money(v)]))).toEqual({
      submitted: '287.25', awaiting: '37.00', approved: '200.25', rejected: '50.00', cancelled: '5.00',
    });
    expect(seen.overTime.map((m) => m.requests)).toEqual([6]);
    expect(seen.byDepartment).toEqual(expect.arrayContaining([expect.objectContaining({ department: 'Science', requests: 1 }), expect.objectContaining({ department: 'No department', requests: 5 })]));
    expect(seen.recent.submitted.map((r) => r.reference)).toEqual(['PR-0004', 'PR-0003', 'PR-0002', 'PR-0001']);
    expect([seen.recent.approved, seen.recent.rejected, seen.recent.cancelled].map((l) => l.map((r) => r.reference))).toEqual([['PR-0001'], ['PR-0002'], ['PR-0005']]);
  });

  it('gives the dashboard and the reports the same figures for the same filters', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const filters: Record<string, string | number>[] = [
      {}, { priority: 'URGENT' }, { priority: 'HIGH' }, { departmentId: w.science.id }, { procurementCategoryId: w.category.id }, { requesterId: w.kofi.staffId },
      { approvalLevel: 2 }, { requestStatus: 'SUBMITTED' }, { requestStatus: 'EVER_SUBMITTED' }, { from: today, to: today }, { to: '2020-01-01' },
    ];
    for (const f of filters) {
      const label = JSON.stringify(f);
      const seen = await w.overview(f);
      const list = await w.run('procurement-requests', f);
      expect(list.total, label).toBe(seen.counts.total);
      expect(metric(list, 'Requests'), label).toBe(seen.counts.total);
      const sum = list.rows.reduce((n, r) => n + Math.round(Number(r.estimatedTotal ?? 0) * 100), 0);
      expect(Math.round(Number(metric(list, 'Estimated total (GHS)') ?? 0) * 100), label).toBe(sum);
      const value = await w.run('procurement-value', f);
      for (const group of ['Status', 'Priority', 'Department', 'Category', 'Month']) {
        expect(value.rows.filter((r) => r.group === group).reduce((n, r) => n + Math.round(Number(r.estimatedTotal) * 100), 0), `${label} ${group}`).toBe(sum);
      }
      expect((await w.run('procurement-approvals', f)).summary[0].value, label).toBe(seen.completedApprovals);
      expect((await w.run('procurement-pending', Object.fromEntries(Object.entries(f).filter(([k]) => k !== 'requestStatus')))).total, label).toBe(
        f.requestStatus === 'EVER_SUBMITTED' ? 2 : seen.counts.awaiting);
    }
  });

  it('counts only the chosen category’s lines', async () => {
    const list = await w.run('procurement-requests', { procurementCategoryId: w.category.id });
    expect(list.rows).toMatchObject([{ reference: 'PR-0001', estimatedTotal: '200.20' }]);
  });

  it('groups requests, with shares', async () => {
    const status = await w.run('procurement-status', { pageSize: 100 });
    const of = (group: string) => Object.fromEntries(status.rows.filter((r) => r.group === group).map((r) => [r.value, [r.requests, r.share]]));
    expect(of('Status')).toEqual({ Draft: [1, '16.7'], 'Awaiting approval': [2, '33.3'], Approved: [1, '16.7'], Rejected: [1, '16.7'], Cancelled: [1, '16.7'] });
    expect(of('Priority')).toEqual({ Normal: [4, '66.7'], High: [1, '16.7'], Urgent: [1, '16.7'] });
    expect(of('Category')).toEqual({ Lab: [1, '16.7'], 'Not in catalogue': [6, '100.0'] });
  });

  it('measures each decision from when the request reached that level, not from when it was drafted', async () => {
    const world3 = await world('Timed');
    const { one, two } = world3.ids;
    // Times are set by the database and then fixed, so its guards are stood down to stage them.
    const guards = async (state: string) => {
      for (const t of ['procurement_requests', 'procurement_decisions']) await migrator.query(`ALTER TABLE ${t} ${state} TRIGGER USER`);
    };
    await guards('DISABLE');
    try {
      const at = (hours: number) => new Date(Date.UTC(2026, 0, 10, 8 + hours)).toISOString();
      await migrator.query('UPDATE procurement_requests SET created_at = $1, submitted_at = $2 WHERE school_id = $3 AND submitted_at IS NOT NULL', [at(-240), at(0), world3.id]);
      await migrator.query('UPDATE procurement_decisions SET decided_at = CASE level WHEN 1 THEN $1::timestamptz ELSE $2::timestamptz END WHERE request_id = $3', [at(2), at(5), one.id]);
      await migrator.query('UPDATE procurement_decisions SET decided_at = CASE level WHEN 1 THEN $1::timestamptz ELSE $2::timestamptz END WHERE request_id = $3', [at(4), at(14), two.id]);
      await migrator.query('UPDATE procurement_decisions SET decided_at = $1 WHERE request_id = $2', [at(9), world3.ids.three.id]);
    } finally {
      await guards('ENABLE');
    }
    const out = await world3.run('procurement-approvals', { sort: 'hours', direction: 'asc' });
    expect(column(out, 'hours')).toEqual(['2.00', '3.00', '4.00', '9.00', '10.00']);
    expect(Object.fromEntries(out.summary.map((m) => [m.label, m.value]))).toEqual({
      Approvals: 4, Rejections: 1, 'Average hours to decide': '5.60', 'Median hours to decide': '4.00',
      'Average hours at level 1': '5.00', 'Average hours at level 2': '6.50',
    });
    const pending = await world3.run('procurement-pending', { sort: 'reference', direction: 'asc' });
    // Level 2 has been waiting since level 1 was approved; level 1 since submission.
    expect(column(pending, 'waitingSince')).toEqual(['2026-01-10T17:00:00.000Z', '2026-01-10T08:00:00.000Z']);
  });

  it('searches, sorts and pages in the database, and says when there is nothing', async () => {
    const refs = async (query: Record<string, string | number>) => column(await w.run('procurement-requests', { sort: 'reference', direction: 'asc', ...query }), 'reference');
    expect(await refs({ search: 'micro' })).toEqual(['PR-0001']);
    expect(await refs({ search: 'PR-0003' })).toEqual(['PR-0003']);
    expect(await refs({ search: 'boateng' })).toEqual(['PR-0003', 'PR-0004', 'PR-0006']);
    expect(await refs({ search: '%' })).toEqual([]);
    expect(await refs({ pageSize: 2, page: 2 })).toEqual(['PR-0003', 'PR-0004']);
    const page = await w.run('procurement-requests', { pageSize: 2, page: 2 });
    expect([page.total, metric(page, 'Estimated total (GHS)')]).toEqual([6, '292.25']);
    for (const key of REPORTS) {
      const empty = await w.run(key, { search: 'nothing at all' });
      expect([empty.rows, empty.total], key).toEqual([[], 0]);
      for (const c of (await w.approver.client.get(`${w.root}/reporting/reports/${key}`).expect(200)).body.columns as { key: string }[]) await w.run(key, { sort: c.key, direction: 'desc' });
    }
    await w.approver.client.get(`${w.root}/reporting/reports/procurement-requests/results?from=2026-02-02&to=2026-01-01`).expect(400);
  });

  it('shows the whole school only to those who may see every request', async () => {
    const reader = await w.member([READ_ALL]);
    for (const who of [reader, w.approver, w.rejecter]) {
      expect((await w.overview({}, who)).counts.total).toBe(6);
      for (const key of REPORTS) await w.run(key, {}, who);
    }
    expect((await w.overview({}, reader)).awaitingMyDecision).toBeNull();

    const own = await w.overview({}, w.ama);
    expect([own.scope, own.counts.total, money(own.values.submitted), own.awaitingMyDecision]).toEqual(['own', 3, '250.25', null]);
    expect(own.filterInfo.map((f) => f.key)).not.toContain('requesterId');
    expect(JSON.stringify(own)).not.toContain('Kofi');
    await w.ama.client.get(`${w.base}/dashboard?requesterId=${w.kofi.staffId}`).expect(400);
    for (const key of REPORTS) {
      await w.ama.client.get(`${w.root}/reporting/reports/${key}/results`).expect(403);
      await w.ama.client.get(`${w.root}/reporting/reports/${key}`).expect(403);
    }
    expect((await w.ama.client.get(`${w.root}/reporting/reports`).expect(200)).body.items).toEqual([]);
    const nobody = await w.member([]);
    await nobody.client.get(`${w.base}/dashboard`).expect(403);
    // Exporting needs its own permission besides.
    await reader.client.post(`${w.root}/reporting/reports/procurement-requests/exports`).send({ format: 'CSV' }).expect(403);
  });

  it('keeps schools apart', async () => {
    await other.approver.client.get(`${w.base}/dashboard`).expect(404);
    await other.approver.client.get(`${w.root}/reporting/reports/procurement-requests/results`).expect(404);
    for (const query of [{ departmentId: w.science.id }, { procurementCategoryId: w.category.id }, { requesterId: w.kofi.staffId }]) {
      await other.approver.client.get(`${other.base}/dashboard`).query(query).expect(400);
      await other.approver.client.get(`${other.root}/reporting/reports/procurement-requests/results`).query(query).expect(400);
    }
    const options = (await w.overview()).filterInfo;
    expect(options.find((f) => f.key === 'requesterId')!.options!.map((o) => o.label)).toEqual(['Ama Mensah', 'Kofi Boateng']);
    expect((await other.overview()).counts.total).toBe(6);
  });

  it('works out blocked requests by the same rule everywhere', async () => {
    const stuck = await world('Stuck');
    // With the only approver gone, both waiting requests are blocked.
    await prisma.schoolRolePermission.deleteMany({ where: { schoolId: stuck.id, permission: APPROVE } });
    const reader = await stuck.member([READ_ALL]);
    const seen = await stuck.overview({}, reader);
    expect([seen.counts.awaiting, seen.counts.blocked]).toEqual([2, 2]);
    expect(seen.recent.blocked.map((r) => r.reference).sort()).toEqual(['PR-0003', 'PR-0004']);
    expect(column(await stuck.run('procurement-requests', { requestStatus: 'BLOCKED', sort: 'reference' }, reader), 'status')).toEqual(['Blocked', 'Blocked']);
    const pending = await stuck.run('procurement-pending', {}, reader);
    expect(column(pending, 'approver')).toEqual(['Blocked: no eligible approver', 'Blocked: no eligible approver']);
    expect(metric(pending, 'Blocked')).toBe(2);
  });

  it('exports what the report shows, with the school, exact amounts and nothing a spreadsheet would run', async () => {
    const screen = await w.run('procurement-requests', { sort: 'reference', direction: 'asc' });
    const out = await w.file('procurement-requests', { sort: 'reference', direction: 'asc' });
    expect(out.lines[0]).toBe('School,Reference,Requester,Department,Request date,Submitted,Priority,Status,Currency,Estimated total,Approval level,Last activity');
    expect(out.lines).toHaveLength(screen.total + 1);
    expect(out.lines[1]).toContain('Bright Academy,PR-0001,Ama Mensah,Science,');
    expect(out.lines[1]).toContain(',Urgent,Approved,GHS,200.25,2 of 2: Head,');
    expect(out.text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);

    const filtered = await w.file('procurement-requests', { filters: { requestStatus: 'SUBMITTED' }, columns: ['reference', 'estimatedTotal'], sort: 'reference' });
    expect(filtered.lines).toEqual(['School,Reference,Estimated total', 'Bright Academy,PR-0003,30.00', 'Bright Academy,PR-0004,7.00']);
    const byPerson = await w.file('procurement-requesters');
    expect(byPerson.lines.slice(1)).toEqual(['Bright Academy,Ama Mensah,GHS,3,2,1,1,1,255.25', 'Bright Academy,Kofi Boateng,GHS,3,2,0,0,0,37.00']);

    // A name that a spreadsheet would run is written as text.
    await prisma.staff.update({ where: { id: w.kofi.staffId }, data: { firstName: '=HYPERLINK("x")' } });
    const guarded = await w.file('procurement-requesters');
    expect(guarded.text).toContain(`"'=HYPERLINK(""x"") Boateng"`);
    await prisma.staff.update({ where: { id: w.kofi.staffId }, data: { firstName: 'Kofi' } });
  });

  it('refuses a file to someone who no longer may see the requests', async () => {
    const leaver = await w.member([READ_ALL, EXPORT]);
    const out = await w.file('procurement-requests', {}, leaver);
    await prisma.schoolRolePermission.deleteMany({ where: { permission: READ_ALL, schoolRole: { assignments: { some: { membershipId: leaver.membership.id } } } } });
    await leaver.client.get(`${w.root}/reporting/exports/${out.id}/file`).expect(403);
  });
});
