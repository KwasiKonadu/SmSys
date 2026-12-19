import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { vi } from 'vitest';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import '../src/access/permissions/index.js';
import { AuditService } from '../src/audit/audit.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { as } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, ORIGIN, truncateAll } from './support/test-app.js';

const ALL_SCHOOL = permissionCatalog.list('SCHOOL').map((p) => p.key);
const FEE_PERMISSIONS = ALL_SCHOOL.filter((k) => k.startsWith('school.fees.'));
const READER = ['school.profile.read', 'school.students.read', 'school.academic.read'];

describe('Student fees', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    fixtures = new Fixtures(prisma);
    migrator = await connectMigrator();
  });
  beforeEach(() => truncateAll(migrator));
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  let counter = 0;
  async function world(name = 'Bright Academy') {
    const n = ++counter;
    const school = await fixtures.school(name);
    const person = async (label: string, permissions: string[]) => {
      const user = await fixtures.user({ email: `${label}${n}@example.test`, fullName: `${label} ${n}` });
      await fixtures.schoolMember(user.id, school.id, permissions);
      return { user, client: as(app, await login(app, user.email)) };
    };
    const narrow: Record<string, Awaited<ReturnType<typeof person>>> = {};
    for (const key of FEE_PERMISSIONS) narrow[key] = await person(key.replace(/\W/g, ''), ['school.profile.read', key]);
    return { id: school.id, base: `/schools/${school.id}`, admin: await person('admin', ALL_SCHOOL), reader: await person('reader', READER), bare: await person('bare', ['school.profile.read']), narrow };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const events = (schoolId: string, type: string) => prisma.auditEvent.findMany({ where: { schoolId, type: type as never }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
  const meta = (e: { metadata: unknown }) => e.metadata as Record<string, unknown>;
  let seq = 0;

  /** An active year, Grades 1-3, a lower-school fee (Grades 1-2, 1500.00) and an upper-school fee (Grade 3, 2500.00). */
  async function setup(w: World, label = '') {
    const c = w.admin.client;
    const year = (await c.post(`${w.base}/academic-years`).send({ name: `2026/2027${label}`, startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
    await c.post(`${w.base}/academic-years/${year.id}/activate`).send({}).expect(200);
    const next = (await c.post(`${w.base}/academic-years`).send({ name: `2027/2028${label}`, startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body;
    const kind = (await c.post(`${w.base}/structure/kinds`).send({ name: `Grade${label}` }).expect(201)).body;
    const unit = async (name: string, sortOrder: number) => (await c.post(`${w.base}/structure/units`).send({ kindId: kind.id, name, sortOrder }).expect(201)).body;
    const [g1, g2, g3, g4] = [await unit('Grade 1', 1), await unit('Grade 2', 2), await unit('Grade 3', 3), await unit('Grade 4', 4)];
    const lower = (await c.post(`${w.base}/fees/configurations`).send({ academicYearId: year.id, name: 'Lower school', amount: '1500.00', unitIds: [g1.id, g2.id] }).expect(201)).body;
    const upper = (await c.post(`${w.base}/fees/configurations`).send({ academicYearId: year.id, name: 'Upper school', amount: '2500.50', unitIds: [g3.id] }).expect(201)).body;
    const methods = (await c.get(`${w.base}/fees/payment-methods`).expect(200)).body.items as { id: string; name: string }[];
    const method = (name: string) => methods.find((m) => m.name === name)!.id;
    return { year, next, g1, g2, g3, g4, lower, upper, cash: method('Cash'), bank: method('Bank transfer'), methods };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function enrolled(w: World, x: Setup, unitId: string, body: Record<string, unknown> = {}) {
    const n = ++seq;
    const s = (await w.admin.client.post(`${w.base}/students`).send({ firstName: `Kid${n}`, lastName: 'Mensah', admissionNumber: `F-${n}`, ...body }).expect(201)).body as { id: string };
    const e = (await w.admin.client.post(`${w.base}/students/${s.id}/enrollments`).send({ academicYearId: x.year.id, unitId }).expect(201)).body as { id: string };
    return { studentId: s.id, enrollmentId: e.id, n };
  }
  /** An enrolled student whose fee is assigned. */
  async function billed(w: World, x: Setup, unitId = x.g1.id) {
    const e = await enrolled(w, x, unitId);
    const a = (await w.admin.client.post(`${w.base}/fees/enrollments/${e.enrollmentId}/assign`).send({}).expect(201)).body as { id: string };
    return { ...e, assignmentId: a.id };
  }
  const pay = (w: World, x: Setup, assignmentId: string, amount: string | number, body: Record<string, unknown> = {}) =>
    w.admin.client.post(`${w.base}/fees/assignments/${assignmentId}/payments`).send({ amount, methodId: x.cash, ...body });
  const assignment = async (w: World, id: string) => (await w.admin.client.get(`${w.base}/fees/assignments/${id}`).expect(200)).body;
  const reverse = (w: World, paymentId: string, reason = 'Entered against the wrong child') => w.admin.client.post(`${w.base}/fees/payments/${paymentId}/reverse`).send({ reason });

  describe('fee configuration', () => {
    it('defines annual fees for school-chosen class groups, in the school currency, with exact decimals', async () => {
      const w = await world();
      const x = await setup(w);
      expect(x.lower).toMatchObject({ name: 'Lower school', amount: '1500.00', currency: 'GHS', status: 'ACTIVE', locked: false, assignmentCount: 0, academicYear: { id: x.year.id } });
      expect(x.lower.units.map((u: { name: string }) => u.name)).toEqual(['Grade 1', 'Grade 2']);
      expect(x.upper.amount).toBe('2500.50');
      const listed = (await w.admin.client.get(`${w.base}/fees/configurations`).query({ academicYearId: x.year.id }).expect(200)).body.items;
      expect(listed.map((c: { name: string }) => c.name)).toEqual(['Lower school', 'Upper school']);
      expect((await prisma.feeConfiguration.findFirstOrThrow({ where: { id: x.upper.id } })).amount.toString()).toBe('2500.5');
      const [created] = await events(w.id, 'FEE_CONFIGURATION_CHANGED');
      expect(created).toMatchObject({ actorUserId: w.admin.user.id, schoolId: w.id });
      expect(meta(created)).toMatchObject({ action: 'created', name: 'Lower school', amount: '1500.00', currency: 'GHS' });
      // The currency is the school's own, whatever it is.
      await w.admin.client.patch(`${w.base}/settings`).send({ currencyCode: 'USD' }).expect(200);
      const usd = (await w.admin.client.post(`${w.base}/fees/configurations`).send({ academicYearId: x.year.id, name: 'Grade 4 fee', amount: '10', unitIds: [x.g4.id] }).expect(201)).body;
      expect(usd).toMatchObject({ currency: 'USD', amount: '10.00' });
    });

    it('rejects invalid amounts, classes, years and conflicting groups, and names the problem', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      const o = await setup(other);
      const post = (body: Record<string, unknown>) => w.admin.client.post(`${w.base}/fees/configurations`).send({ academicYearId: x.year.id, name: 'Extra', amount: '100', unitIds: [x.g4.id], ...body });
      for (const amount of ['0', '-5', '12.345', 'abc', '', '1e3', 0, -1, 0.001]) await post({ amount }).expect(400);
      await post({ unitIds: [] }).expect(400);
      await post({ name: '' }).expect(400);
      await post({ unitIds: [o.g1.id] }).expect(400); // another school's class
      await post({ academicYearId: o.year.id }).expect(400); // another school's year
      expect((await post({ name: 'lower SCHOOL' }).expect(409)).body.code).toBe('FEE_CONFIGURATION_EXISTS');
      const clash = await post({ unitIds: [x.g2.id, x.g4.id] }).expect(409);
      expect(clash.body).toMatchObject({ code: 'FEE_UNIT_CONFLICT', conflicts: [{ unit: 'Grade 2', configuration: 'Lower school' }] });
      // A class tied to another year cannot be priced for this one.
      const scoped = (await w.admin.client.post(`${w.base}/structure/units`).send({ kindId: (await w.admin.client.post(`${w.base}/structure/kinds`).send({ name: 'Section', yearScoped: true, rank: 5 }).expect(201)).body.id, name: 'Next only', academicYearId: x.next.id, sortOrder: 9 }).expect(201)).body;
      await post({ unitIds: [scoped.id] }).expect(400);
      expect(await prisma.feeConfiguration.count({ where: { schoolId: w.id } })).toBe(2);
    });

    it('edits an unassigned fee freely, and fixes the amount and classes once it has been assigned', async () => {
      const w = await world();
      const x = await setup(w);
      const edited = (await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ amount: '1800', unitIds: [x.g1.id, x.g2.id, x.g4.id], expectedUpdatedAt: x.lower.updatedAt }).expect(200)).body;
      expect(edited.amount).toBe('1800.00');
      expect(edited.units).toHaveLength(3);
      expect((await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ name: 'x', expectedUpdatedAt: x.lower.updatedAt }).expect(409)).body.code).toBe('STALE_UPDATE');

      const s = await billed(w, x, x.g1.id);
      const locked = await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ amount: '1' }).expect(409);
      expect(locked.body.code).toBe('FEE_CONFIGURATION_ASSIGNED');
      await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ unitIds: [x.g1.id] }).expect(409);
      const renamed = (await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ name: 'Junior school', description: 'Years 1 to 2' }).expect(200)).body;
      expect(renamed).toMatchObject({ name: 'Junior school', amount: '1800.00', locked: true, assignmentCount: 1 });
      // The fee that was given keeps what it was given.
      expect(await assignment(w, s.assignmentId)).toMatchObject({ description: 'Lower school', amount: '1800.00' });
      expect(await prisma.feeConfiguration.findFirstOrThrow({ where: { id: x.lower.id } })).toMatchObject({ name: 'Junior school' });
      expect((await events(w.id, 'FEE_CONFIGURATION_CHANGED')).map((e) => meta(e).action)).toEqual(['created', 'created', 'updated', 'updated']);
    });

    it('deactivates a fee without touching assigned fees, frees its classes, and refuses a clashing reactivation', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x, x.g1.id);
      await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ status: 'INACTIVE' }).expect(200);
      expect(await assignment(w, s.assignmentId)).toMatchObject({ amount: '1500.00', description: 'Lower school' });
      const later = await enrolled(w, x, x.g2.id);
      expect((await w.admin.client.post(`${w.base}/fees/enrollments/${later.enrollmentId}/assign`).send({}).expect(409)).body.code).toBe('NO_APPLICABLE_FEE');
      const replacement = (await w.admin.client.post(`${w.base}/fees/configurations`).send({ academicYearId: x.year.id, name: 'Lower school 2', amount: '1600', unitIds: [x.g1.id, x.g2.id] }).expect(201)).body;
      expect((await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ status: 'ACTIVE' }).expect(409)).body.code).toBe('FEE_UNIT_CONFLICT');
      await w.admin.client.post(`${w.base}/fees/enrollments/${later.enrollmentId}/assign`).send({}).expect(201);
      expect((await assignment(w, (await prisma.feeAssignment.findFirstOrThrow({ where: { enrollmentId: later.enrollmentId } })).id)).amount).toBe('1600.00');
      expect(replacement.status).toBe('ACTIVE');
      expect((await events(w.id, 'FEE_CONFIGURATION_CHANGED')).map((e) => meta(e).action)).toContain('deactivated');
    });

    it('freezes the configuration of a completed year', async () => {
      const w = await world();
      const x = await setup(w);
      await w.admin.client.post(`${w.base}/academic-years/${x.year.id}/complete`).send({}).expect(200);
      await w.admin.client.post(`${w.base}/fees/configurations`).send({ academicYearId: x.year.id, name: 'Late', amount: '5', unitIds: [x.g4.id] }).expect(409);
      await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ amount: '2000' }).expect(409);
      await w.admin.client.patch(`${w.base}/fees/configurations/${x.lower.id}`).send({ status: 'INACTIVE' }).expect(200);
    });

    it('keeps its own payment methods, with defaults the school can extend', async () => {
      const w = await world();
      const x = await setup(w);
      expect(x.methods.map((m) => m.name)).toEqual(['Cash', 'Bank transfer', 'Mobile money', 'Other']);
      const added = (await w.admin.client.post(`${w.base}/fees/payment-methods`).send({ name: 'Cheque' }).expect(201)).body.items;
      expect(added.map((m: { name: string }) => m.name)).toContain('Cheque');
      await w.admin.client.post(`${w.base}/fees/payment-methods`).send({ name: 'cheque' }).expect(409);
      const cheque = added.find((m: { name: string }) => m.name === 'Cheque');
      const s = await billed(w, x);
      await pay(w, x, s.assignmentId, 100, { methodId: cheque.id }).expect(201);
      await w.admin.client.patch(`${w.base}/fees/payment-methods/${cheque.id}`).send({ status: 'INACTIVE' }).expect(200);
      await pay(w, x, s.assignmentId, 100, { methodId: cheque.id }).expect(400);
      expect((await assignment(w, s.assignmentId)).payments[0].method).toBe('Cheque'); // history keeps the name it had
      const other = await world('Other School');
      const foreign = (await other.admin.client.get(`${other.base}/fees/payment-methods`).expect(200)).body.items[0];
      await pay(w, x, s.assignmentId, 100, { methodId: foreign.id }).expect(400);
    });
  });

  describe('fee assignment', () => {
    it('gives an enrolment the fee for its class as a snapshot, once, and not before the school asks', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await enrolled(w, x, x.g1.id);
      expect(await prisma.feeAssignment.count()).toBe(0); // enrolling does not bill
      const a = (await w.admin.client.post(`${w.base}/fees/enrollments/${e.enrollmentId}/assign`).send({}).expect(201)).body;
      expect(a).toMatchObject({
        amount: '1500.00', currency: 'GHS', description: 'Lower school', status: 'UNPAID', balance: '1500.00', paid: '0.00',
        academicYear: { id: x.year.id, name: '2026/2027' }, unit: { id: x.g1.id, name: 'Grade 1' }, student: { id: e.studentId }, enrollment: { id: e.enrollmentId },
      });
      const row = await prisma.feeAssignment.findFirstOrThrow({ where: { id: a.id } });
      expect(row).toMatchObject({ schoolId: w.id, studentId: e.studentId, enrollmentId: e.enrollmentId, academicYearId: x.year.id, unitId: x.g1.id, feeConfigurationId: x.lower.id, assignedByUserId: w.admin.user.id });
      expect((await w.admin.client.post(`${w.base}/fees/enrollments/${e.enrollmentId}/assign`).send({}).expect(409)).body.code).toBe('FEE_ALREADY_ASSIGNED');
      const noFee = await enrolled(w, x, x.g4.id);
      expect((await w.admin.client.post(`${w.base}/fees/enrollments/${noFee.enrollmentId}/assign`).send({}).expect(409)).body.code).toBe('NO_APPLICABLE_FEE');
      expect(await prisma.feeAssignment.count()).toBe(1);
      const [event] = await events(w.id, 'FEE_ASSIGNMENT_CHANGED');
      expect(meta(event)).toMatchObject({ action: 'assigned', assignmentId: a.id, amount: '1500.00', class: 'Grade 1' });
    });

    it('is a property of the enrolment: nothing is stored on the student, and later enrolments start without a fee', async () => {
      const w = await world();
      const x = await setup(w);
      const cols = await migrator.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name IN ('students', 'people', 'enrollments') AND (column_name LIKE '%fee%' OR column_name LIKE '%balance%' OR column_name LIKE '%amount%')`);
      expect(cols.rows).toEqual([]);
      const s = await billed(w, x, x.g1.id);
      await w.admin.client.post(`${w.base}/academic-years/${x.next.id}/activate`).send({}).catch(() => undefined);
      // Move forward: the new enrolment is unbilled, the old one keeps its fee and its history.
      await w.admin.client.patch(`${w.base}/settings`).send({ allowOverlappingYears: true }).expect(200);
      const next = (await w.admin.client.post(`${w.base}/students/${s.studentId}/enrollments`).send({ academicYearId: x.next.id, unitId: x.g2.id }).expect(201)).body;
      expect(await prisma.feeAssignment.count({ where: { enrollmentId: next.id } })).toBe(0);
      const view = (await w.admin.client.get(`${w.base}/fees/students/${s.studentId}`).expect(200)).body;
      expect(view.enrollments).toHaveLength(2);
      expect(view.enrollments.find((e: { id: string }) => e.id === s.enrollmentId).fee).toMatchObject({ amount: '1500.00', status: 'UNPAID' });
      expect(view.enrollments.find((e: { id: string }) => e.id === next.id).fee).toBeNull();
      expect(view.totals).toEqual([{ currency: 'GHS', assigned: '1500.00', paid: '0.00', balance: '1500.00' }]);
    });

    it('does not change a fee when the student changes class, is renamed, or leaves', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x, x.g1.id);
      await pay(w, x, s.assignmentId, 1500).expect(201);
      await w.admin.client.patch(`${w.base}/enrollments/${s.enrollmentId}`).send({ unitId: x.g3.id }).expect(200);
      await w.admin.client.patch(`${w.base}/students/${s.studentId}`).send({ lastName: 'Boateng' }).expect(200);
      let a = await assignment(w, s.assignmentId);
      expect(a).toMatchObject({ amount: '1500.00', unit: { name: 'Grade 1' }, status: 'PAID', balance: '0.00', student: { name: expect.stringContaining('Boateng') } });
      await w.admin.client.post(`${w.base}/enrollments/${s.enrollmentId}/end`).send({ outcome: 'GRADUATE' }).expect(200);
      a = await assignment(w, s.assignmentId);
      expect(a).toMatchObject({ status: 'PAID', enrollment: { status: 'GRADUATED' } });
      expect((await prisma.student.findUniqueOrThrow({ where: { id: s.studentId } })).status).toBe('GRADUATED');
    });

    it('previews who would be charged what, flags the rest, and assigns the chosen enrolments together', async () => {
      const w = await world();
      const x = await setup(w);
      const a = await enrolled(w, x, x.g1.id);
      const b = await enrolled(w, x, x.g2.id);
      const c = await enrolled(w, x, x.g3.id);
      const d = await enrolled(w, x, x.g4.id); // no fee configured
      const billedOne = await billed(w, x, x.g1.id);
      const preview = (await w.admin.client.get(`${w.base}/fees/assignments/preview`).query({ academicYearId: x.year.id, show: 'all' }).expect(200)).body;
      const byId = new Map<string, { eligible: boolean; reason: string | null; proposed: { amount: string } | null; assigned: unknown }>(preview.items.map((i: { enrollmentId: string }) => [i.enrollmentId, i]));
      expect(byId.get(a.enrollmentId)).toMatchObject({ eligible: true, proposed: { amount: '1500.00' } });
      expect(byId.get(c.enrollmentId)).toMatchObject({ eligible: true, proposed: { amount: '2500.50' } });
      expect(byId.get(d.enrollmentId)).toMatchObject({ eligible: false, reason: 'No fee is configured for this class' });
      expect(byId.get(billedOne.enrollmentId)).toMatchObject({ eligible: false, reason: 'Already has a fee' });
      expect(preview.summary).toMatchObject({ eligible: 3, alreadyAssigned: 1, withoutFee: 1, totals: [{ currency: 'GHS', amount: '5500.50' }] });
      const unassigned = (await w.admin.client.get(`${w.base}/fees/assignments/preview`).query({ academicYearId: x.year.id }).expect(200)).body;
      expect(unassigned.items.map((i: { enrollmentId: string }) => i.enrollmentId)).not.toContain(billedOne.enrollmentId);
      const byGroup = (await w.admin.client.get(`${w.base}/fees/assignments/preview`).query({ academicYearId: x.year.id, configurationId: x.upper.id }).expect(200)).body;
      expect(byGroup.items.map((i: { enrollmentId: string }) => i.enrollmentId)).toEqual([c.enrollmentId]);

      const done = (await w.admin.client.post(`${w.base}/fees/assignments/bulk`).send({ academicYearId: x.year.id, enrollmentIds: [a.enrollmentId, b.enrollmentId, c.enrollmentId] }).expect(201)).body;
      expect(done).toMatchObject({ count: 3, totals: [{ currency: 'GHS', amount: '5500.50' }] });
      expect(await prisma.feeAssignment.count({ where: { schoolId: w.id } })).toBe(4);
      const [, event] = (await events(w.id, 'FEE_ASSIGNMENT_CHANGED')).slice(-2);
      expect(meta(event)).toMatchObject({ action: 'bulk_assigned', count: 3 });
    });

    it('assigns nothing at all when any chosen enrolment cannot be given a fee, and reports every problem', async () => {
      const w = await world();
      const x = await setup(w);
      const a = await enrolled(w, x, x.g1.id);
      const b = await enrolled(w, x, x.g4.id);
      const already = await billed(w, x, x.g2.id);
      const missing = '00000000-0000-4000-8000-000000000000';
      const res = await w.admin.client.post(`${w.base}/fees/assignments/bulk`).send({ academicYearId: x.year.id, enrollmentIds: [a.enrollmentId, b.enrollmentId, already.enrollmentId, missing] }).expect(400);
      expect(res.body.code).toBe('FEE_ASSIGNMENT_INVALID');
      expect(res.body.problems).toHaveLength(3);
      expect(await prisma.feeAssignment.count()).toBe(1);

      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await w.admin.client.post(`${w.base}/fees/assignments/bulk`).send({ academicYearId: x.year.id, enrollmentIds: [a.enrollmentId] }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.feeAssignment.count()).toBe(1); // rolled back with its audit entry
      await w.admin.client.post(`${w.base}/fees/assignments/bulk`).send({ academicYearId: x.year.id, enrollmentIds: [a.enrollmentId] }).expect(201);
    });

    it('refuses duplicates under concurrency: simultaneous assignments give one fee', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await enrolled(w, x, x.g1.id);
      const results = await Promise.all([1, 2, 3, 4].map(() => w.admin.client.post(`${w.base}/fees/enrollments/${e.enrollmentId}/assign`).send({})));
      expect(results.map((r) => r.status).sort((p, q) => p - q)).toEqual([201, 409, 409, 409]);
      const [f, g] = [await enrolled(w, x, x.g2.id), await enrolled(w, x, x.g2.id)];
      const bulk = await Promise.all([f, g, f].map((q) => w.admin.client.post(`${w.base}/fees/assignments/bulk`).send({ academicYearId: x.year.id, enrollmentIds: [q.enrollmentId] })));
      expect(bulk.map((r) => r.status).sort((p, q) => p - q)).toEqual([201, 201, 400]);
      expect(await prisma.feeAssignment.count({ where: { enrollmentId: e.enrollmentId } })).toBe(1);
    });

    it('corrects a genuine error by replacing the fee, keeping the original, the reason and who did it', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x, x.g1.id);
      await w.admin.client.patch(`${w.base}/enrollments/${s.enrollmentId}`).send({ unitId: x.g3.id }).expect(200); // placed in Grade 3 after being billed as Grade 1
      const url = `${w.base}/fees/assignments/${s.assignmentId}/correct`;
      await w.admin.client.post(url).send({ reason: '' }).expect(400);
      await w.admin.client.post(url).send({ reason: 'no' }).expect(400);
      const done = (await w.admin.client.post(url).send({ reason: 'Student was placed in Grade 3 before billing' }).expect(201)).body;
      expect(done.replacement).toMatchObject({ amount: '2500.50', description: 'Upper school', unit: { name: 'Grade 3' }, status: 'UNPAID' });
      expect(done.assignment).toMatchObject({ status: 'SUPERSEDED', amount: '1500.00', correction: { reason: 'Student was placed in Grade 3 before billing', replacementId: done.replacement.id, correctedBy: expect.stringContaining('admin') } });
      expect(done.replacement.replacementFor).toMatchObject({ assignmentId: s.assignmentId });
      const view = (await w.admin.client.get(`${w.base}/fees/students/${s.studentId}`).expect(200)).body;
      expect(view.enrollments[0].fee.id).toBe(done.replacement.id);
      expect(view.enrollments[0].earlierFees.map((f: { id: string }) => f.id)).toEqual([s.assignmentId]);
      expect(view.totals).toEqual([{ currency: 'GHS', assigned: '2500.50', paid: '0.00', balance: '2500.50' }]);
      expect((await w.admin.client.post(url).send({ reason: 'Trying again' }).expect(409)).body.code).toBe('FEE_ALREADY_CORRECTED');
      const [event] = (await events(w.id, 'FEE_ASSIGNMENT_CHANGED')).slice(-1);
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(meta(event)).toMatchObject({ action: 'corrected', amountBefore: '1500.00', amountAfter: '2500.50', reason: 'Student was placed in Grade 3 before billing' });
      expect(await prisma.feeAssignment.count({ where: { enrollmentId: s.enrollmentId } })).toBe(2);
      // Announced for notification, with the change that caused it.
      expect(await prisma.notificationEvent.findMany({ where: { type: 'fee.assigned' } })).toHaveLength(2); // the original and its replacement
    });

    it('withdraws a fee given in error, needs payments reversed first, and allows a fee to be given again', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x, x.g1.id);
      const paid = (await pay(w, x, s.assignmentId, 200).expect(201)).body;
      const url = `${w.base}/fees/assignments/${s.assignmentId}/correct`;
      expect((await w.admin.client.post(url).send({ reason: 'Not a pupil here', withdraw: true }).expect(409)).body.code).toBe('FEE_HAS_PAYMENTS');
      await reverse(w, paid.id).expect(200);
      const done = (await w.admin.client.post(url).send({ reason: 'Not a pupil here', withdraw: true }).expect(201)).body;
      expect(done.replacement).toBeNull();
      expect(done.assignment.status).toBe('SUPERSEDED');
      await pay(w, x, s.assignmentId, 50).expect(409); // superseded
      expect((await w.admin.client.get(`${w.base}/fees/students/${s.studentId}`).expect(200)).body.enrollments[0].fee).toBeNull();
      await w.admin.client.post(`${w.base}/fees/enrollments/${s.enrollmentId}/assign`).send({}).expect(201);
      // Reversed payments stay with the assignment they were made against.
      expect((await assignment(w, s.assignmentId)).payments).toHaveLength(1);
    });
  });

  describe('payments and balances', () => {
    it('records partial and full payments, and the status and balance follow them', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      expect(await assignment(w, s.assignmentId)).toMatchObject({ status: 'UNPAID', paid: '0.00', balance: '1500.00' });
      const first = (await pay(w, x, s.assignmentId, '600.25', { reference: 'MM-1', payerName: 'Kofi Mensah', notes: 'Part one', paidOn: '2026-09-10' }).expect(201)).body;
      expect(first).toMatchObject({ amount: '600.25', currency: 'GHS', paidOn: '2026-09-10', method: 'Cash', reference: 'MM-1', payerName: 'Kofi Mensah', notes: 'Part one', status: 'VALID', recordedBy: expect.stringContaining('admin') });
      expect(await assignment(w, s.assignmentId)).toMatchObject({ status: 'PARTIALLY_PAID', paid: '600.25', balance: '899.75' });
      await pay(w, x, s.assignmentId, 899.75, { methodId: x.bank, reference: 'TRX-9' }).expect(201);
      expect(await assignment(w, s.assignmentId)).toMatchObject({ status: 'PAID', paid: '1500.00', balance: '0.00' });
      const [event] = await events(w.id, 'FEE_PAYMENT_RECORDED');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(meta(event)).toMatchObject({ amount: '600.25', balanceAfter: '899.75', hasReference: true });
      expect(JSON.stringify(meta(event))).not.toMatch(/Kofi|Part one|MM-1/); // payer, notes and references stay out of the log
      // Decimal arithmetic is exact where floats are not.
      const t = await billed(w, x);
      for (let i = 0; i < 3; i++) await pay(w, x, t.assignmentId, '0.10', { reference: `T-${i}` }).expect(201);
      expect(await assignment(w, t.assignmentId)).toMatchObject({ paid: '0.30', balance: '1499.70' });
      // Announced for notification, with the change that caused it.
      const announced = await prisma.notificationEvent.findMany({ where: { type: 'fee.payment_received' } });
      expect(announced).toHaveLength(5); // one per payment
      expect(announced.map((a) => (a.payload as { vars: { amount: string } }).vars.amount)).toContain('600.25');
      expect((await prisma.notificationEvent.findMany({ where: { type: 'fee.assigned' } })).length).toBe(2);
    });

    it('rejects zero, negative, malformed and mismatched payments', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      for (const amount of ['0', '0.00', '-10', '12.345', 'ten', '', 0, -1]) await pay(w, x, s.assignmentId, amount).expect(400);
      expect((await pay(w, x, s.assignmentId, 10, { currency: 'USD' }).expect(400)).body.message[0]).toContain('GHS');
      await pay(w, x, s.assignmentId, 10, { currency: 'ghs' }).expect(201);
      await pay(w, x, s.assignmentId, 10, { paidOn: '2999-01-01' }).expect(400);
      await pay(w, x, s.assignmentId, 10, { methodId: '00000000-0000-4000-8000-000000000000' }).expect(400);
      await pay(w, x, s.assignmentId, 10, { surprise: 1 }).expect(400);
      await w.admin.client.post(`${w.base}/fees/assignments/00000000-0000-4000-8000-000000000000/payments`).send({ amount: 1, methodId: x.cash }).expect(404);
      expect(await prisma.feePayment.count()).toBe(1);
    });

    it('refuses to take more than is owed, including when fully paid', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      await pay(w, x, s.assignmentId, 1000).expect(201);
      const over = await pay(w, x, s.assignmentId, '500.01', { reference: 'O-1' }).expect(409);
      expect(over.body).toMatchObject({ code: 'OVERPAYMENT', outstanding: '500.00', currency: 'GHS' });
      await pay(w, x, s.assignmentId, 500, { reference: 'O-2' }).expect(201);
      expect((await pay(w, x, s.assignmentId, '0.01', { reference: 'O-3' }).expect(409)).body.message).toMatch(/fully paid/);
      expect(await prisma.feePayment.count()).toBe(2);
      expect(await prisma.feeReceipt.count()).toBe(2);
    });

    it('does not record the same payment twice: repeated requests, reused references, and accidental double entry', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      const key = 'b0a1c2d3-aaaa-4bbb-8ccc-000000000001';
      const first = (await pay(w, x, s.assignmentId, 100, { idempotencyKey: key }).expect(201)).body;
      const again = (await pay(w, x, s.assignmentId, 100, { idempotencyKey: key }).expect(201)).body;
      expect(again).toMatchObject({ id: first.id, replayed: true });
      expect((await pay(w, x, s.assignmentId, 150, { idempotencyKey: key }).expect(409)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await prisma.feePayment.count()).toBe(1);

      await pay(w, x, s.assignmentId, 50, { reference: 'Bank Ref 77' }).expect(201);
      expect((await pay(w, x, s.assignmentId, 50, { reference: 'bank-ref-77' }).expect(409)).body.code).toBe('DUPLICATE_PAYMENT_REFERENCE');
      await pay(w, x, s.assignmentId, 50, { reference: 'Bank Ref 77', methodId: x.bank }).expect(201); // another method, another namespace

      await pay(w, x, s.assignmentId, 20).expect(201);
      expect((await pay(w, x, s.assignmentId, 20).expect(409)).body.code).toBe('POSSIBLE_DUPLICATE_PAYMENT');
      await pay(w, x, s.assignmentId, 20, { confirmDuplicate: true }).expect(201);
      // Simultaneous identical requests with one key: one payment.
      const racing = await Promise.all([1, 2, 3, 4].map(() => pay(w, x, s.assignmentId, 10, { idempotencyKey: 'b0a1c2d3-aaaa-4bbb-8ccc-000000000002' })));
      expect(racing.every((r) => r.status === 201)).toBe(true);
      expect(new Set(racing.map((r) => r.body.id)).size).toBe(1);
      expect(await prisma.feePayment.count()).toBe(6);
    });

    it('stays exact under concurrency: simultaneous payments never exceed the fee', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => pay(w, x, s.assignmentId, 400, { reference: `C-${i}` })));
      const ok = results.filter((r) => r.status === 201);
      expect(ok).toHaveLength(3);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'OVERPAYMENT')).toBe(true);
      expect(await assignment(w, s.assignmentId)).toMatchObject({ paid: '1200.00', balance: '300.00', status: 'PARTIALLY_PAID' });
      expect(await prisma.feePayment.count()).toBe(3);
      const left = await Promise.all([pay(w, x, s.assignmentId, 300, { reference: 'L-1' }), pay(w, x, s.assignmentId, 300, { reference: 'L-2' })]);
      expect(left.map((r) => r.status).sort((p, q) => p - q)).toEqual([201, 409]);
      expect((await assignment(w, s.assignmentId)).balance).toBe('0.00');
    });
  });

  describe('receipts', () => {
    it('issues a unique receipt for each payment, in order, even when payments arrive together', async () => {
      const w = await world();
      const x = await setup(w);
      const fees = await Promise.all(Array.from({ length: 6 }, () => billed(w, x)));
      const results = await Promise.all(fees.map((f) => pay(w, x, f.assignmentId, 100)));
      expect(results.every((r) => r.status === 201)).toBe(true);
      const numbers = (await prisma.feeReceipt.findMany({ where: { schoolId: w.id } })).map((r) => r.number).sort();
      expect(numbers).toEqual(['RCT-000001', 'RCT-000002', 'RCT-000003', 'RCT-000004', 'RCT-000005', 'RCT-000006']);
      expect(new Set(results.map((r) => r.body.receipt.number)).size).toBe(6);
      // Each school counts for itself.
      const other = await world('Other School');
      const y = await setup(other);
      const o = await billed(other, y);
      expect((await pay(other, y, o.assignmentId, 5).expect(201)).body.receipt.number).toBe('RCT-000001');
      await expect(migrator.query(`INSERT INTO fee_receipts (id, school_id, payment_id, number, sequence, school_name, student_name, academic_year_name, unit_name, fee_description, amount, currency, method_name, paid_on, balance_after, issued_by_user_id, issued_by_name)
        SELECT gen_random_uuid(), school_id, id, 'RCT-000001', 99, 's', 's', 'y', 'u', 'd', 1, 'GHS', 'm', now(), 0, recorded_by_user_id, 'x' FROM fee_payments WHERE school_id = $1 LIMIT 1`, [other.id])).rejects.toThrow(/fee_receipts_school_id_(number|payment_id)_key/);
    });

    it('does not use up a receipt number when the payment fails, and issues receipt events with the payment', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      await pay(w, x, s.assignmentId, 10, { reference: 'R-1' }).expect(201);
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await pay(w, x, s.assignmentId, 10, { reference: 'R-2' }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.feePayment.count()).toBe(1);
      expect(await prisma.feeReceipt.count()).toBe(1);
      const second = (await pay(w, x, s.assignmentId, 10, { reference: 'R-2' }).expect(201)).body;
      expect(second.receipt.number).toBe('RCT-000002'); // no gap, and the reference was not left reserved
      expect((await events(w.id, 'FEE_RECEIPT_ISSUED')).map((e) => meta(e).receiptNumber)).toEqual(['RCT-000001', 'RCT-000002']);
      expect((await events(w.id, 'FEE_PAYMENT_RECORDED')).length).toBe(2);
    });

    it('shows what was true when it was issued, however the student or school changes afterwards', async () => {
      const w = await world();
      const x = await setup(w);
      await w.admin.client.patch(`${w.base}/settings`).send({ officialEmail: 'office@bright.test', officialPhone: '+233 30 222 3333', addressLine: '5 School Road', town: 'Accra' }).expect(200);
      const s = await billed(w, x, x.g1.id);
      const paid = (await pay(w, x, s.assignmentId, 400, { reference: 'REF-1', payerName: 'Auntie Ama', paidOn: '2026-09-15' }).expect(201)).body;
      const before = (await w.admin.client.get(`${w.base}/fees/payments/${paid.id}/receipt`).expect(200)).body;
      expect(before).toMatchObject({
        number: 'RCT-000001', status: 'VALID', amount: '400.00', currency: 'GHS', method: 'Cash', paidOn: '2026-09-15', reference: 'REF-1', payerName: 'Auntie Ama', balanceAfter: '1100.00',
        academicYear: '2026/2027', class: 'Grade 1', feeDescription: 'Lower school', issuedBy: expect.stringContaining('admin'), issuedAt: expect.any(String),
        school: { name: 'Bright Academy', email: 'office@bright.test', phone: '+233 30 222 3333', address: '5 School Road, Accra' },
        student: { name: `Kid${s.n} Mensah`, admissionNumber: `F-${s.n}` },
      });
      await w.admin.client.patch(`${w.base}/students/${s.studentId}`).send({ firstName: 'Renamed', admissionNumber: 'NEW-1' }).expect(200);
      await w.admin.client.patch(`${w.base}/enrollments/${s.enrollmentId}`).send({ unitId: x.g2.id }).expect(200);
      await w.admin.client.patch(`${w.base}/settings`).send({ officialEmail: 'new@bright.test', addressLine: 'Elsewhere' }).expect(200);
      const after = (await w.admin.client.get(`${w.base}/fees/receipts/${before.id}`).expect(200)).body;
      expect(after).toEqual(before);
      // A second payment, after the class change, shows the class at that time.
      const later = (await pay(w, x, s.assignmentId, 100, { reference: 'REF-2' }).expect(201)).body;
      expect((await w.admin.client.get(`${w.base}/fees/payments/${later.id}/receipt`).expect(200)).body).toMatchObject({ class: 'Grade 2', student: { name: 'Renamed Mensah', admissionNumber: 'NEW-1' }, balanceAfter: '1000.00' });
    });
  });

  describe('reversals', () => {
    it('reverses a payment with a reason, restores the balance, and keeps the payment and its receipt', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      const p1 = (await pay(w, x, s.assignmentId, 1500).expect(201)).body;
      expect(await assignment(w, s.assignmentId)).toMatchObject({ status: 'PAID', balance: '0.00' });
      await w.admin.client.post(`${w.base}/fees/payments/${p1.id}/reverse`).send({}).expect(400);
      await w.admin.client.post(`${w.base}/fees/payments/${p1.id}/reverse`).send({ reason: '   ' }).expect(400);
      await w.admin.client.post(`${w.base}/fees/payments/${p1.id}/reverse`).send({ reason: 'ok' }).expect(400);
      const done = (await reverse(w, p1.id, 'Cheque bounced').expect(200)).body;
      expect(done).toMatchObject({ id: p1.id, status: 'REVERSED', amount: '1500.00', reversal: { reason: 'Cheque bounced', reversedBy: expect.stringContaining('admin') } });
      expect(await assignment(w, s.assignmentId)).toMatchObject({ status: 'REVERSED', paid: '0.00', reversed: '1500.00', balance: '1500.00' });
      const receipt = (await w.admin.client.get(`${w.base}/fees/payments/${p1.id}/receipt`).expect(200)).body;
      expect(receipt).toMatchObject({ number: 'RCT-000001', status: 'REVERSED', amount: '1500.00', balanceAfter: '0.00', reversal: { reason: 'Cheque bounced' } });
      expect(await prisma.feePayment.count()).toBe(1);
      expect((await reverse(w, p1.id).expect(409)).body.code).toBe('PAYMENT_ALREADY_REVERSED');
      const [event] = await events(w.id, 'FEE_PAYMENT_REVERSED');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(meta(event)).toMatchObject({ paymentId: p1.id, receiptNumber: 'RCT-000001', reason: 'Cheque bounced', balanceAfter: '1500.00' });
      await w.admin.client.get(`${w.base}/fees/payments/00000000-0000-4000-8000-000000000000`).expect(404);
      await w.admin.client.post(`${w.base}/fees/payments/00000000-0000-4000-8000-000000000000/reverse`).send({ reason: 'No such payment' }).expect(404);
    });

    it('takes a replacement payment as a new payment with its own receipt, and reconstructs the whole history', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      const wrong = (await pay(w, x, s.assignmentId, 700, { reference: 'WRONG-1' }).expect(201)).body;
      await reverse(w, wrong.id, 'Amount typed wrongly').expect(200);
      const right = (await pay(w, x, s.assignmentId, 600, { reference: 'WRONG-1' }).expect(201)).body; // the bank reference may be reused once its payment is reversed
      expect(right.receipt.number).toBe('RCT-000002');
      const a = await assignment(w, s.assignmentId);
      expect(a).toMatchObject({ status: 'PARTIALLY_PAID', paid: '600.00', reversed: '700.00', balance: '900.00' });
      expect(a.payments.map((p: { amount: string; reversal: unknown }) => [p.amount, !!p.reversal])).toEqual([['700.00', true], ['600.00', false]]);
      // Balance = fee − Σ(payments without a reversal), straight from the rows.
      const { rows } = await migrator.query<{ balance: string }>(
        `SELECT (a.amount - COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NULL), 0))::text AS balance FROM fee_assignments a LEFT JOIN fee_payments p ON p.assignment_id = a.id
         LEFT JOIN fee_payment_reversals r ON r.payment_id = p.id WHERE a.id = $1 GROUP BY a.amount`, [s.assignmentId]);
      expect(rows[0].balance).toBe('900.00');
      const history = (await w.admin.client.get(`${w.base}/fees/history`).query({ assignmentId: s.assignmentId }).expect(200)).body.items.map((e: { type: string }) => e.type).reverse();
      expect(history).toEqual(['FEE_ASSIGNMENT_CHANGED', 'FEE_PAYMENT_RECORDED', 'FEE_RECEIPT_ISSUED', 'FEE_PAYMENT_REVERSED', 'FEE_PAYMENT_RECORDED', 'FEE_RECEIPT_ISSUED']);
    });

    it('reverses once under concurrency, and rolls back with its audit entry', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      const p = (await pay(w, x, s.assignmentId, 300).expect(201)).body;
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await reverse(w, p.id).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.feePaymentReversal.count()).toBe(0);
      expect((await assignment(w, s.assignmentId)).paid).toBe('300.00');
      const results = await Promise.all([1, 2, 3, 4, 5].map(() => reverse(w, p.id, 'Duplicate click')));
      expect(results.map((r) => r.status).sort((m, n) => m - n)).toEqual([200, 409, 409, 409, 409]);
      expect(await prisma.feePaymentReversal.count()).toBe(1);
      expect((await events(w.id, 'FEE_PAYMENT_REVERSED')).length).toBe(1);
    });

    it('serialises a reversal against a new payment so the balance never exceeds the fee', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      const p = (await pay(w, x, s.assignmentId, 1000).expect(201)).body;
      for (let i = 0; i < 3; i++) {
        const [r] = await Promise.all([reverse(w, p.id, `Reversal ${i}`), pay(w, x, s.assignmentId, 700, { reference: `X-${i}` })]);
        expect(r.status === 200 || r.status === 409).toBe(true);
        const a = await assignment(w, s.assignmentId);
        expect(Number(a.paid)).toBeLessThanOrEqual(1500);
        expect(Number(a.balance)).toBeGreaterThanOrEqual(0);
        if (r.status === 200) break;
      }
    });
  });

  describe('immutability and integrity', () => {
    it('cannot edit or delete payments, receipts, reversals or corrections, even as the application or the owner', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      const p = (await pay(w, x, s.assignmentId, 100).expect(201)).body;
      await reverse(w, p.id).expect(200);
      const t = await billed(w, x);
      await w.admin.client.post(`${w.base}/fees/assignments/${t.assignmentId}/correct`).send({ reason: 'Wrong group entirely', withdraw: true }).expect(201);
      for (const table of ['fee_payments', 'fee_receipts', 'fee_payment_reversals', 'fee_assignment_corrections']) {
        await expect(prisma.$executeRawUnsafe(`UPDATE ${table} SET school_id = school_id`)).rejects.toThrow(/permission denied/);
        await expect(prisma.$executeRawUnsafe(`DELETE FROM ${table}`)).rejects.toThrow(/permission denied/);
        await expect(migrator.query(`UPDATE ${table} SET school_id = school_id`)).rejects.toThrow(/cannot be changed or deleted/);
        await expect(migrator.query(`DELETE FROM ${table}`)).rejects.toThrow(/cannot be changed or deleted/);
      }
      // A fee assignment may only gain its superseded mark.
      await expect(prisma.$executeRawUnsafe(`UPDATE fee_assignments SET amount = 1`)).rejects.toThrow(/permission denied/);
      await expect(prisma.$executeRawUnsafe(`DELETE FROM fee_assignments`)).rejects.toThrow(/permission denied/);
      await expect(migrator.query(`UPDATE fee_assignments SET amount = 1 WHERE id = $1`, [s.assignmentId])).rejects.toThrow(/cannot be changed/);
      await expect(migrator.query(`UPDATE fee_assignments SET superseded_at = NULL WHERE id = $1`, [t.assignmentId])).rejects.toThrow(/cannot be changed/);
      await expect(migrator.query(`DELETE FROM fee_assignments WHERE id = $1`, [s.assignmentId])).rejects.toThrow(/cannot be deleted/);
      // Audit history is append-only too.
      await expect(prisma.$executeRawUnsafe(`DELETE FROM audit_events WHERE type::text LIKE 'FEE_%'`)).rejects.toThrow(/permission denied/);
      await expect(prisma.$executeRawUnsafe(`UPDATE audit_events SET metadata = '{}'::jsonb WHERE type::text LIKE 'FEE_%'`)).rejects.toThrow(/permission denied/);
      expect(await prisma.feePayment.count()).toBe(1);
    });

    it('is enforced by the database: ownership, currency, amounts and one-fee-per-enrolment', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      const y = await setup(other);
      const s = await billed(w, x);
      const o = await billed(other, y);
      const paid = (await pay(w, x, s.assignmentId, 100).expect(201)).body;
      const insertPayment = (schoolId: string, assignmentId: string, enrollmentId: string, amount: string, currency = 'GHS') => migrator.query(
        `INSERT INTO fee_payments (id, school_id, assignment_id, enrollment_id, amount, currency, paid_on, method_id, method_name, recorded_by_user_id)
         SELECT gen_random_uuid(), $1, $2, $3, $4, $5, now(), id, name, $6 FROM fee_payment_methods WHERE school_id = $1 LIMIT 1`, [schoolId, assignmentId, enrollmentId, amount, currency, w.admin.user.id]);
      await insertPayment(w.id, s.assignmentId, s.enrollmentId, '5.00');
      await expect(insertPayment(w.id, s.assignmentId, s.enrollmentId, '0')).rejects.toThrow(/fee_payments_amount_check/);
      await expect(insertPayment(w.id, s.assignmentId, s.enrollmentId, '-3')).rejects.toThrow(/fee_payments_amount_check/);
      await expect(insertPayment(w.id, s.assignmentId, s.enrollmentId, '5', 'ghs')).rejects.toThrow(/fee_payments_currency_check/);
      await expect(insertPayment(w.id, s.assignmentId, o.enrollmentId, '5')).rejects.toThrow(/foreign key/); // the enrolment must be the fee's own
      await expect(insertPayment(other.id, s.assignmentId, s.enrollmentId, '5')).rejects.toThrow(/foreign key/); // and the school's
      await expect(insertPayment(w.id, o.assignmentId, o.enrollmentId, '5')).rejects.toThrow(/foreign key/);
      await expect(migrator.query(`INSERT INTO fee_payment_reversals (id, school_id, payment_id, reason, reversed_by_user_id) VALUES (gen_random_uuid(), $1, $2, 'x', $3)`, [other.id, paid.id, w.admin.user.id])).rejects.toThrow(/foreign key/);
      await expect(migrator.query(`INSERT INTO fee_payment_reversals (id, school_id, payment_id, reason, reversed_by_user_id) VALUES (gen_random_uuid(), $1, $2, '  ', $3)`, [w.id, paid.id, w.admin.user.id])).rejects.toThrow(/fee_payment_reversals_reason_check/);
      const copy = (amount: string, currency = 'GHS') => migrator.query(
        `INSERT INTO fee_assignments (id, school_id, student_id, enrollment_id, academic_year_id, unit_id, academic_year_name, unit_name, description, amount, currency, assigned_on, assigned_by_user_id)
         SELECT gen_random_uuid(), school_id, student_id, enrollment_id, academic_year_id, unit_id, academic_year_name, unit_name, description, $1, $2, assigned_on, assigned_by_user_id FROM fee_assignments WHERE id = $3`, [amount, currency, s.assignmentId]);
      await expect(copy('100')).rejects.toThrow(/fee_assignments_one_current_key/);
      await expect(copy('0')).rejects.toThrow(/fee_assignments_amount_check/);
      await expect(migrator.query(`INSERT INTO fee_assignments (id, school_id, student_id, enrollment_id, academic_year_id, unit_id, academic_year_name, unit_name, description, amount, currency, assigned_on, assigned_by_user_id)
        SELECT gen_random_uuid(), $1, student_id, enrollment_id, academic_year_id, unit_id, 'y', 'u', 'd', 10, 'GHS', now(), assigned_by_user_id FROM fee_assignments WHERE id = $2`, [other.id, s.assignmentId])).rejects.toThrow(/foreign key/);
      await expect(migrator.query(`INSERT INTO fee_configuration_units (school_id, fee_configuration_id, academic_year_id, status, unit_id) VALUES ($1, $2, $3, 'ACTIVE', $4)`, [w.id, x.lower.id, x.year.id, x.g3.id])).rejects.toThrow(/fee_configuration_units_one_active_key/);
      await expect(migrator.query(`INSERT INTO fee_configuration_units (school_id, fee_configuration_id, academic_year_id, status, unit_id) VALUES ($1, $2, $3, 'ACTIVE', $4)`, [w.id, x.lower.id, x.year.id, y.g4.id])).rejects.toThrow(/foreign key/);
      await expect(migrator.query(`UPDATE fee_configurations SET amount = 0 WHERE id = $1`, [x.lower.id])).rejects.toThrow(/fee_configurations_amount_check/);
      await expect(migrator.query(`DELETE FROM enrollments WHERE id = $1`, [s.enrollmentId])).rejects.toThrow(/foreign key|violates/); // an enrolment with a fee cannot vanish
    });

    it('blocks deleting a class or year that fees depend on', async () => {
      const w = await world();
      const x = await setup(w);
      await w.admin.client.delete(`${w.base}/structure/units/${x.g4.id}`).expect(200).catch(() => undefined);
      const status = (await w.admin.client.delete(`${w.base}/structure/units/${x.g3.id}`)).status;
      expect([409, 400]).toContain(status);
      expect(await prisma.structureUnit.count({ where: { id: x.g3.id } })).toBe(1);
      expect([409, 400]).toContain((await w.admin.client.delete(`${w.base}/academic-years/${x.year.id}`)).status);
    });
  });

  describe('permissions and isolation', () => {
    it('enforces a permission on every route, in the backend', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x);
      const spare = await enrolled(w, x, x.g2.id);
      const p = (await pay(w, x, s.assignmentId, 50).expect(201)).body;
      const none = request(app.getHttpServer());
      const routes: [string, string, string, Record<string, unknown>?][] = [
        ['get', 'fees/configurations', 'configurations.read'],
        ['get', `fees/configurations/${x.lower.id}`, 'configurations.read'],
        ['post', 'fees/configurations', 'configurations.manage', { academicYearId: x.year.id, name: 'Z', amount: '1', unitIds: [x.g4.id] }],
        ['patch', `fees/configurations/${x.upper.id}`, 'configurations.manage', { description: 'x' }],
        ['get', 'fees/payment-methods', 'configurations.read'],
        ['post', 'fees/payment-methods', 'configurations.manage', { name: 'Voucher' }],
        ['patch', `fees/payment-methods/${x.cash}`, 'configurations.manage', { sortOrder: 1 }],
        ['get', 'fees/assignments', 'assignments.read'],
        ['get', `fees/assignments/preview?academicYearId=${x.year.id}`, 'assignments.read'],
        ['get', `fees/students/${s.studentId}`, 'assignments.read'],
        ['post', `fees/enrollments/${spare.enrollmentId}/assign`, 'assignments.manage', {}],
        ['post', 'fees/assignments/bulk', 'assignments.manage', { academicYearId: x.year.id, enrollmentIds: [spare.enrollmentId] }],
        ['post', `fees/assignments/${s.assignmentId}/correct`, 'assignments.manage', { reason: 'Because of a mistake', withdraw: true }],
        ['get', `fees/assignments/${s.assignmentId}`, 'payments.read'],
        ['get', 'fees/payments', 'payments.read'],
        ['get', `fees/payments/${p.id}`, 'payments.read'],
        ['post', `fees/assignments/${s.assignmentId}/payments`, 'payments.record', { amount: '1', methodId: x.cash, reference: 'PERM-1' }],
        ['get', `fees/payments/${p.id}/receipt`, 'receipts.read'],
        ['get', `fees/receipts/${p.receipt.id}`, 'receipts.read'],
        ['post', `fees/payments/${p.id}/reverse`, 'payments.reverse', { reason: 'Permission check' }],
        ['get', 'fees/reports/summary', 'reports.read'],
        ['get', 'fees/export', 'export'],
        ['get', 'fees/history', 'history.read'],
      ];
      for (const [method, path, permission, body] of routes) {
        const url = `${w.base}/${path}`;
        const label = `${method} ${path.split('?')[0]}`;
        const call = (c: { [m: string]: (u: string) => request.Test }) => (body ? c[method](url).send(body) : c[method](url));
        const unauth = await call(none as never).set('Origin', ORIGIN);
        expect(unauth.status, `${label} without a session`).toBe(401);
        expect((await call(w.bare.client as never)).status, `${label} with no fee permission`).toBe(403);
        expect((await call(w.reader.client as never)).status, `${label} with student read only`).toBe(403);
        const fullKey = `school.fees.${permission}`;
        for (const [key, who] of Object.entries(w.narrow)) {
          const status = (await call(who.client as never)).status;
          if (key === fullKey) expect([401, 403], `${label} with ${key}`).not.toContain(status);
          else expect(status, `${label} with ${key}`).toBe(403);
        }
      }
    });

    it('keeps other schools out: no reading, paying, reversing or exporting across tenants', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      const y = await setup(other);
      const s = await billed(w, x);
      const p = (await pay(w, x, s.assignmentId, 50).expect(201)).body;
      const foreign = other.admin.client;
      // Another school's administrator, naming their own school but our records.
      for (const path of [`assignments/${s.assignmentId}`, `payments/${p.id}`, `payments/${p.id}/receipt`, `receipts/${p.receipt.id}`, `configurations/${x.lower.id}`, `students/${s.studentId}`]) {
        expect((await foreign.get(`${other.base}/fees/${path}`)).status, path).toBe(404);
      }
      await foreign.post(`${other.base}/fees/assignments/${s.assignmentId}/payments`).send({ amount: '5', methodId: y.cash }).expect(404);
      await foreign.post(`${other.base}/fees/payments/${p.id}/reverse`).send({ reason: 'Not yours to reverse' }).expect(404);
      await foreign.post(`${other.base}/fees/assignments/${s.assignmentId}/correct`).send({ reason: 'Not yours either', withdraw: true }).expect(404);
      await foreign.post(`${other.base}/fees/enrollments/${s.enrollmentId}/assign`).send({}).expect(404);
      await foreign.patch(`${other.base}/fees/configurations/${x.lower.id}`).send({ name: 'Hijacked' }).expect(404);
      await foreign.post(`${other.base}/fees/assignments/bulk`).send({ academicYearId: x.year.id, enrollmentIds: [s.enrollmentId] }).expect(400);
      // And naming our school at all.
      await foreign.get(`${w.base}/fees/payments`).expect(404);
      await foreign.get(`${w.base}/fees/export`).expect(404);
      expect((await foreign.get(`${other.base}/fees/payments`).expect(200)).body.total).toBe(0);
      expect((await foreign.get(`${other.base}/fees/assignments`).expect(200)).body.total).toBe(0);
      expect((await foreign.get(`${other.base}/fees/history`).expect(200)).body.items.map((e: { type: string }) => e.type)).not.toContain('FEE_PAYMENT_RECORDED');
      expect(JSON.stringify((await foreign.get(`${other.base}/fees/reports/summary`).expect(200)).body.totals)).toBe('[]');
      const csv = (await foreign.get(`${other.base}/fees/export`).query({ kind: 'payments' }).expect(200)).text;
      expect(csv).not.toContain(s.studentId);
      expect(csv.trim().split('\r\n')).toHaveLength(1);
    });

    it('attributes every financial action to the person who did it', async () => {
      const w = await world();
      const x = await setup(w);
      const cashier = w.narrow['school.fees.payments.record'];
      const s = await billed(w, x);
      const p = (await cashier.client.post(`${w.base}/fees/assignments/${s.assignmentId}/payments`).send({ amount: '10', methodId: x.cash }).expect(201)).body;
      expect(p.recordedBy).toBe(cashier.user.fullName);
      const supervisor = w.narrow['school.fees.payments.reverse'];
      await supervisor.client.post(`${w.base}/fees/payments/${p.id}/reverse`).send({ reason: 'Recorded by mistake' }).expect(200);
      const by = async (type: string) => (await events(w.id, type)).map((e) => e.actorUserId);
      expect(await by('FEE_PAYMENT_RECORDED')).toEqual([cashier.user.id]);
      expect(await by('FEE_RECEIPT_ISSUED')).toEqual([cashier.user.id]);
      expect(await by('FEE_PAYMENT_REVERSED')).toEqual([supervisor.user.id]);
      const history = (await w.admin.client.get(`${w.base}/fees/history`).expect(200)).body.items;
      expect(history.find((e: { type: string }) => e.type === 'FEE_PAYMENT_REVERSED')).toMatchObject({ actor: supervisor.user.fullName });
      const receipt = await prisma.feeReceipt.findFirstOrThrow({ where: { paymentId: p.id } });
      expect(receipt).toMatchObject({ issuedByUserId: cashier.user.id, issuedByName: cashier.user.fullName });
    });
  });

  describe('reports and exports', () => {
    async function ledger(w: World) {
      const x = await setup(w);
      const a = await billed(w, x, x.g1.id); // 1500
      const b = await billed(w, x, x.g2.id); // 1500
      const c = await billed(w, x, x.g3.id); // 2500.50
      const d = await billed(w, x, x.g1.id); // 1500, unpaid
      await pay(w, x, a.assignmentId, 1500, { paidOn: '2026-09-02' }).expect(201);
      await pay(w, x, b.assignmentId, 500, { paidOn: '2026-10-05' }).expect(201);
      const reversed = (await pay(w, x, c.assignmentId, 1000, { paidOn: '2026-10-20' }).expect(201)).body;
      await reverse(w, reversed.id, 'Bounced').expect(200);
      return { x, a, b, c, d };
    }

    it('computes totals by year, group and class from the underlying rows', async () => {
      const w = await world();
      const { x } = await ledger(w);
      const summary = (await w.admin.client.get(`${w.base}/fees/reports/summary`).query({ academicYearId: x.year.id }).expect(200)).body;
      expect(summary.totals[0]).toMatchObject({ currency: 'GHS', fees: 4, assigned: '7000.50', collected: '2000.00', reversed: '1000.00', outstanding: '5000.50', unpaid: 2, partiallyPaid: 1, fullyPaid: 1 });
      expect(summary.byYear).toMatchObject([{ label: '2026/2027', assigned: '7000.50', collected: '2000.00' }]);
      expect(summary.byGroup.map((g: { label: string; assigned: string; collected: string }) => [g.label, g.assigned, g.collected])).toEqual([['Lower school', '4500.00', '2000.00'], ['Upper school', '2500.50', '0.00']]);
      expect(summary.byUnit.map((g: { label: string; collected: string }) => [g.label, g.collected])).toEqual([['Grade 1', '1500.00'], ['Grade 2', '500.00'], ['Grade 3', '0.00']]);
      expect(summary.reversedPaymentCount).toBe(1);
    });

    it('lists unpaid, partly paid, paid and reversed students, and payments by date range', async () => {
      const w = await world();
      const { x, a, b, c, d } = await ledger(w);
      const ids = async (query: Record<string, string>) => (await w.admin.client.get(`${w.base}/fees/assignments`).query({ academicYearId: x.year.id, ...query }).expect(200)).body.items.map((i: { id: string }) => i.id);
      expect(await ids({ status: 'UNPAID' })).toEqual([d.assignmentId]);
      expect(await ids({ status: 'PARTIALLY_PAID' })).toEqual([b.assignmentId]);
      expect(await ids({ status: 'PAID' })).toEqual([a.assignmentId]);
      expect(await ids({ status: 'REVERSED' })).toEqual([c.assignmentId]);
      expect(await ids({ unitId: x.g3.id })).toEqual([c.assignmentId]);
      expect((await ids({ configurationId: x.lower.id })).length).toBe(3);
      expect(await ids({ search: `F-${a.n}` })).toEqual([a.assignmentId]);
      const amounts = async (query: Record<string, string>) => (await w.admin.client.get(`${w.base}/fees/payments`).query(query).expect(200)).body.items.map((p: { amount: string }) => p.amount);
      expect(await amounts({ from: '2026-10-01', to: '2026-10-31' })).toEqual(['1000.00', '500.00']);
      expect(await amounts({ from: '2026-10-01', to: '2026-10-31', state: 'reversed' })).toEqual(['1000.00']);
      expect(await amounts({ state: 'valid' })).toEqual(['500.00', '1500.00']);
      expect((await w.admin.client.get(`${w.base}/fees/payments`).query({ studentId: b.studentId }).expect(200)).body.total).toBe(1);
    });

    it('exports CSV with its own permission, an audit record, escaped cells and a statement per student', async () => {
      const w = await world();
      const x = await setup(w);
      const s = await billed(w, x, x.g1.id, );
      await w.admin.client.patch(`${w.base}/students/${s.studentId}`).send({ firstName: '=HYPERLINK("http://evil")' }).expect(200);
      await pay(w, x, s.assignmentId, 100, { payerName: '@SUM(A1)', reference: '+cmd' }).expect(201);
      const payments = await w.admin.client.get(`${w.base}/fees/export`).query({ kind: 'payments' }).expect(200);
      expect(payments.headers['content-type']).toMatch(/text\/csv/);
      expect(payments.headers['content-disposition']).toContain('fee-payments.csv');
      expect(payments.text).toContain("\"'=HYPERLINK(\"\"http://evil\"\")");
      expect(payments.text).toContain("'@SUM(A1)");
      expect(payments.text).toContain("'+cmd");
      expect(payments.text).toContain('RCT-000001');
      const fees = await w.admin.client.get(`${w.base}/fees/export`).query({ kind: 'assignments', academicYearId: x.year.id, status: 'PARTIALLY_PAID' }).expect(200);
      expect(fees.text.trim().split('\r\n')).toHaveLength(2);
      expect(fees.text).toContain('1400.00');
      const statement = await w.admin.client.get(`${w.base}/fees/export`).query({ kind: 'payments', studentId: s.studentId }).expect(200);
      expect(statement.text.trim().split('\r\n')).toHaveLength(2);
      const exports = await events(w.id, 'FEE_EXPORTED');
      expect(exports.map((e) => [meta(e).kind, meta(e).rows])).toEqual([['payments', 1], ['assignments', 1], ['payments', 1]]);
      expect(exports.every((e) => e.actorUserId === w.admin.user.id)).toBe(true);
      // Reading payments is not exporting them.
      await w.narrow['school.fees.payments.read'].client.get(`${w.base}/fees/export`).expect(403);
      await w.narrow['school.fees.export'].client.get(`${w.base}/fees/payments`).expect(403);
      await w.admin.client.get(`${w.base}/fees/export`).query({ kind: 'nonsense' }).expect(400);
    });
  });
});
