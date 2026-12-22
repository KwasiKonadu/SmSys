import { readdirSync } from 'node:fs';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { unzipSync } from 'fflate';
import type pg from 'pg';
import request from 'supertest';
import { vi } from 'vitest';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import '../src/access/permissions/index.js';
import { AuditService } from '../src/audit/audit.service.js';
import { ExportService } from '../src/data/export/export.service.js';
import { PACKAGE_SCHEMA } from '../src/data/export/package.js';
import { verifyBytes } from './support/verify-package.js';
import { BATCH_SIZE, ImportProcessor } from '../src/data/import/import.processor.js';
import { ImportRegistry } from '../src/data/import/registry.js';
import { readTable } from '../src/data/table-reader.js';
import { writeXlsx } from '../src/data/xlsx.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { as } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, truncateAll } from './support/test-app.js';

const ALL = permissionCatalog.list('SCHOOL').map((p) => p.key);
const MAX_BYTES = 200_000;

describe('Data import and export', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;
  let processor: ImportProcessor;
  let exporter: ExportService;

  beforeAll(async () => {
    app = await createTestApp({ IMPORT_MAX_BYTES: MAX_BYTES, IMPORT_MAX_ROWS: 600, EXPORT_MAX_ROWS: 200 });
    prisma = app.get(PrismaService);
    processor = app.get(ImportProcessor);
    exporter = app.get(ExportService);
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
  async function member(schoolId: string, permissions: string[]) {
    const user = await fixtures.user({ email: `u${++counter}@example.test`, fullName: `User ${counter}` });
    const membership = await fixtures.schoolMember(user.id, schoolId, permissions);
    return { user, membership, client: as(app, await login(app, user.email)) };
  }
  /** A school with an active year and two classes, and an administrator who holds everything. */
  async function world(name = 'Bright Academy') {
    const school = await fixtures.school(name);
    const admin = await member(school.id, ALL);
    const base = `/schools/${school.id}`;
    const c = admin.client;
    const year = (await c.post(`${base}/academic-years`).send({ name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
    await c.post(`${base}/academic-years/${year.id}/activate`).send({}).expect(200);
    const kind = (await c.post(`${base}/structure/kinds`).send({ name: 'Class' }).expect(201)).body;
    const unit = async (label: string) => (await c.post(`${base}/structure/units`).send({ kindId: kind.id, name: label }).expect(201)).body as { id: string; name: string };
    return { id: school.id, name, base, admin, year, a: await unit('Class A'), b: await unit('Class B') };
  }
  type World = Awaited<ReturnType<typeof world>>;
  type Actor = Awaited<ReturnType<typeof member>>;

  const csv = (...lines: string[]) => Buffer.from(lines.join('\n') + '\n');
  const upload = (w: World, type: string, bytes: Buffer, who: Actor = w.admin) =>
    who.client.post(`${w.base}/imports`).query({ type, fileName: `${type}.csv` }).set('Content-Type', 'application/octet-stream').send(bytes);
  const drain = async () => {
    while (await processor.next());
  };
  const job = async (w: World, id: string) => (await w.admin.client.get(`${w.base}/imports/${id}`).expect(200)).body;
  const rowsOf = async (w: World, id: string, show = 'all') => (await w.admin.client.get(`${w.base}/imports/${id}/rows`).query({ show, pageSize: 100 }).expect(200)).body.items;
  const messages = async (w: World, id: string) => (await rowsOf(w, id)).flatMap((r: { number: number; messages: { text: string }[] }) => r.messages.map((m) => `${r.number}: ${m.text}`)).join('\n');
  async function validated(w: World, type: string, bytes: Buffer, over: { mode?: string; options?: object; mapping?: object } = {}) {
    const up = (await upload(w, type, bytes).expect(201)).body;
    await w.admin.client.put(`${w.base}/imports/${up.id}/mapping`).send({ mapping: over.mapping ?? up.mapping, mode: over.mode ?? up.mode, options: over.options ?? {} }).expect(200);
    await drain();
    return job(w, up.id);
  }
  const approve = (w: World, j: { id: string; revision: number }, who: Actor = w.admin) => who.client.post(`${w.base}/imports/${j.id}/approve`).send({ revision: j.revision, confirm: true });
  async function run(w: World, type: string, bytes: Buffer, over: Parameters<typeof validated>[3] = {}) {
    const ready = await validated(w, type, bytes, over);
    if (ready.status !== 'READY_FOR_REVIEW') throw new Error(`${ready.status}: ${await messages(w, ready.id)}`);
    await approve(w, ready).expect(200);
    await drain();
    return job(w, ready.id);
  }
  const audits = (w: World, type: string) => prisma.auditEvent.findMany({ where: { schoolId: w.id, type: type as 'IMPORT_UPLOADED' } });
  const students = (...rows: string[]) => csv('Admission number,First name,Last name,Date of birth,Gender', ...rows);
  const many = (count: number) => students(...Array.from({ length: count }, (_, i) => `S${i},Pupil,Number${i},2015-01-01,F`));
  async function pupils(w: World) {
    await run(w, 'STUDENTS', csv('Admission number,First name,Last name', 'A1,Ama,Boateng', 'A2,Kofi,Mensah'));
    await run(w, 'ENROLLMENTS', csv('Admission number,Academic year,Class,Enrolled on', 'A1,2026/2027,Class A,2026-09-01', 'A2,2026/2027,Class A,2026-09-01'));
    const found = await prisma.student.findMany({ where: { schoolId: w.id }, orderBy: { admissionNumber: 'asc' }, include: { enrollments: true } });
    return found.map((s) => ({ id: s.id, enrollmentId: s.enrollments[0].id }));
  }

  describe('the import lifecycle', () => {
    it('writes nothing until approved, then writes what was previewed, and keeps the history', async () => {
      const w = await world();
      const file = csv(
        'Adm No,Given name,Surname,DOB,Sex,House',
        'A1,Ama,Boateng,2015-02-01,FEMALE,Blue',
        'A1,Ama,Boateng,2015-02-01,FEMALE,Blue',
        'A2,Kofi,Mensah,31/02/2015,MALE,Red',
        'A1,Yaw,Other,,,',
        ',No,Number,,,',
        'A3,"=HYPERLINK(""x"")",Test,,,',
      );
      const up = (await upload(w, 'STUDENTS', file).expect(201)).body;
      expect(up).toMatchObject({ status: 'MAPPING_REQUIRED', format: 'CSV', totalRows: 6, mapping: { fields: { admissionNumber: 'Adm No', firstName: 'Given name', lastName: 'Surname', dateOfBirth: 'DOB', gender: 'Sex' } } });
      const ready = await validated(w, 'STUDENTS', file, { mapping: { ...up.mapping, extra: ['House'] } });
      expect(ready).toMatchObject({ status: 'READY_FOR_REVIEW', summary: { total: 6, valid: 3, duplicate: 1, invalid: 1, conflict: 1, create: 3 } });
      expect(await messages(w, ready.id)).toMatch(/3: The same as line 2[\s\S]*4: Date of birth.*not a date[\s\S]*5: Line 2 is about the same record[\s\S]*6: No admission number: one will be given/);
      expect(await prisma.student.count()).toBe(0);
      await w.admin.client.post(`${w.base}/imports/${ready.id}/approve`).send({ revision: ready.revision }).expect(400); // confirmation is explicit
      await approve(w, { ...ready, revision: ready.revision + 1 }).expect(409);
      await approve(w, ready).expect(200);
      await drain();
      const done = await job(w, ready.id);
      expect(done).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', created: 3, skipped: 1, failed: 2, processedRows: 6, approvedBy: w.admin.user.fullName });
      expect(done.history.map((h: { to: string }) => h.to)).toEqual(['UPLOADED', 'MAPPING_REQUIRED', 'VALIDATING', 'READY_FOR_REVIEW', 'APPROVED', 'PROCESSING', 'COMPLETED_WITH_ERRORS']);
      expect((await prisma.student.findFirstOrThrow({ where: { admissionNumber: 'A1' }, include: { person: true } }))).toMatchObject({ status: 'ACTIVE', extra: { House: 'Blue' }, person: { firstName: 'Ama', gender: 'FEMALE' } });
      const report = await w.admin.client.get(`${w.base}/imports/${done.id}/errors.csv`).expect(200);
      expect(report.text).toContain('Line,Outcome,Reason,Adm No');
      expect(report.text).toContain('5,failed,');
      const formula = await w.admin.client.get(`${w.base}/students/export`).expect(200);
      expect(formula.text).toContain(`"'=HYPERLINK(""x"")"`);
      for (const type of ['IMPORT_UPLOADED', 'IMPORT_MAPPING_CHANGED', 'IMPORT_VALIDATED', 'IMPORT_APPROVED', 'IMPORT_PROCESSED', 'IMPORT_FILE_DOWNLOADED']) {
        const events = await audits(w, type);
        expect(events.length, type).toBeGreaterThan(0);
        expect(JSON.stringify(events.map((e) => e.metadata)), type).not.toMatch(/Ama|Boateng|2015-02-01/);
      }
      // Finished is finished, in the API and in the database.
      await approve(w, done).expect(409);
      await w.admin.client.post(`${w.base}/imports/${done.id}/cancel`).expect(409);
      await w.admin.client.post(`${w.base}/imports/${done.id}/retry`).expect(409);
      await w.admin.client.put(`${w.base}/imports/${done.id}/mapping`).send({ mapping: up.mapping, mode: 'CREATE_ONLY', options: {} }).expect(409);
      await expect(migrator.query(`UPDATE import_jobs SET status = 'APPROVED'`)).rejects.toThrow(/finished import/);
      await expect(migrator.query('DELETE FROM import_events')).rejects.toThrow(/cannot be changed/);
      await expect(prisma.importJob.deleteMany()).rejects.toThrow(/permission denied|denied access/);
    });

    it('reads XLSX, and refuses unsafe, oversized and unknown files', async () => {
      const w = await world();
      const sheet = writeXlsx([['Admission number', 'First name', 'Last name'], ['X1', 'Esi', 'Owusu']]);
      expect(await run(w, 'STUDENTS', sheet)).toMatchObject({ format: 'XLSX', status: 'COMPLETED', created: 1 });
      const refused = async (bytes: Buffer, status: number, message: RegExp) => {
        const res = await upload(w, 'STUDENTS', bytes).expect(status);
        expect(res.body.message).toMatch(message);
      };
      await refused(Buffer.from('%PDF-1.4 x'), 400, /not a spreadsheet/);
      await refused(Buffer.from('a,b\n"1'), 400, /malformed/);
      await refused(many(601), 400, /at most 600 rows/);
      await refused(Buffer.alloc(MAX_BYTES + 1, 'a'), 413, /at most/);
      expect((await w.admin.client.get(`${w.base}/imports/limits`).expect(200)).body).toEqual({ maxBytes: MAX_BYTES, maxRows: 600 });
      expect((await upload(w, 'STUDENTS', Buffer.alloc(7 * 1024 * 1024, 'a')).expect(413)).body.message).toMatch(/too large/);
      await upload(w, 'NOTHING', sheet).expect(400);
      expect(await prisma.importJob.count()).toBe(1);
    });

    it('lets a person correct values and decide possible duplicates, revalidating each time', async () => {
      const w = await world();
      await run(w, 'STUDENTS', students('A1,Ama,Boateng,2015-02-01,FEMALE'));
      let j = await validated(w, 'STUDENTS', students('A9,Ama,Boateng,2015-02-01,FEMALE', 'A10,Kojo,Addo,notadate,MALE'));
      expect(j).toMatchObject({ status: 'VALIDATION_FAILED', summary: { review: 1, invalid: 1 } });
      const [review] = await rowsOf(w, j.id, 'problems');
      expect(review.messages[0].candidates).toMatchObject([{ label: 'Ama Boateng (A1)' }]);
      const edit = (number: number, body: object) => w.admin.client.patch(`${w.base}/imports/${j.id}/rows/${number}`).send(body);
      await edit(2, { decision: { action: 'CREATE' } }).expect(200);
      await edit(3, { values: { 'Date of birth': '2015-03-04' } }).expect(200);
      await edit(3, { values: { Nope: 'x' } }).expect(400);
      await edit(99, { values: {} }).expect(404);
      await drain();
      const revised = await job(w, j.id);
      expect(revised).toMatchObject({ status: 'READY_FOR_REVIEW', summary: { create: 2, review: 0, invalid: 0 } });
      await approve(w, j).expect(409); // the revision that was looked at has gone
      await approve(w, revised).expect(200);
      await drain();
      expect(await prisma.student.count()).toBe(3);
      expect((await prisma.importRow.findFirstOrThrow({ where: { importId: j.id, number: 3 } })).cells).toContain('notadate'); // the source is kept
    });

    it('updates only when asked to, only profile fields, never an archived record', async () => {
      const w = await world();
      await run(w, 'STUDENTS', students('A1,Ama,Boateng,2015-02-01,FEMALE', 'A2,Kofi,Mensah,,MALE'));
      const change = csv('Admission number,First name,Last name,Phone,Status', 'A1,Ama,Boateng,0241112222,WITHDRAWN', 'A2,Kofi,Mensah,0243334444,');
      const createOnly = await validated(w, 'STUDENTS', change);
      expect(createOnly.summary).toMatchObject({ conflict: 2, create: 0, update: 0 });
      await prisma.student.updateMany({ where: { admissionNumber: 'A2' }, data: { status: 'ARCHIVED', archivedAt: new Date() } });
      const done = await run(w, 'STUDENTS', change, { mode: 'SAFE_UPDATE' });
      expect(done).toMatchObject({ updated: 1, failed: 1 });
      const ama = await prisma.student.findFirstOrThrow({ where: { admissionNumber: 'A1' }, include: { person: true } });
      expect(ama).toMatchObject({ status: 'ACTIVE', person: { phone: '0241112222', gender: 'FEMALE' } });
    });
  });

  describe('batches, retries and concurrency', () => {
    it('writes each row once however many workers run, and reports progress batch by batch', async () => {
      const w = await world();
      const ready = await validated(w, 'STUDENTS', many(250));
      await approve(w, ready).expect(200);
      await processor.next();
      expect(await job(w, ready.id)).toMatchObject({ status: 'PROCESSING', processedRows: BATCH_SIZE, created: BATCH_SIZE });
      await Promise.all(Array.from({ length: 4 }, () => processor.next()));
      await drain();
      expect(await job(w, ready.id)).toMatchObject({ status: 'COMPLETED', processedRows: 250, created: 250 });
      expect(await prisma.student.count()).toBe(250);
    });

    it('rolls back a batch that fails, continues from it, gives up after five faults and can be retried', async () => {
      const w = await world();
      const ready = await validated(w, 'STUDENTS', many(150));
      await approve(w, ready).expect(200);
      await processor.next();
      const broken = vi.spyOn(processor as unknown as { apply: (...a: unknown[]) => Promise<unknown> }, 'apply');
      const real = (processor as unknown as { apply: (...a: unknown[]) => Promise<unknown> }).apply;
      let calls = 0;
      broken.mockImplementation(function (this: unknown, ...args: unknown[]) {
        if (++calls % 20 === 0) throw new Error('connection lost');
        return real.apply(processor, args);
      });
      for (let i = 0; i < 5; i++) await processor.next();
      expect(await job(w, ready.id)).toMatchObject({ status: 'FAILED', processedRows: 100 });
      expect(await prisma.student.count()).toBe(100);
      expect(await processor.next()).toBe(false);
      vi.restoreAllMocks();
      await w.admin.client.post(`${w.base}/imports/${ready.id}/retry`).expect(200);
      await drain();
      expect(await job(w, ready.id)).toMatchObject({ status: 'COMPLETED', created: 150 });
      expect(await prisma.student.count()).toBe(150);
    });

    it('fails one row without losing the rest of its batch', async () => {
      const w = await world();
      const ready = await validated(w, 'STUDENTS', many(3));
      await approve(w, ready).expect(200);
      // Someone takes the number between preview and processing.
      await w.admin.client.post(`${w.base}/students`).send({ firstName: 'Other', lastName: 'Child', admissionNumber: 'S1' }).expect(201);
      await drain();
      expect(await job(w, ready.id)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', created: 2, failed: 1 });
      expect(await messages(w, ready.id)).toMatch(/changed after the preview.*S1 belongs to Other Child/);
    });

    it('stops at the next batch when cancelled, and can be cancelled before anything is written', async () => {
      const w = await world();
      const first = await validated(w, 'STUDENTS', many(150));
      await w.admin.client.post(`${w.base}/imports/${first.id}/cancel`).expect(200);
      await drain();
      expect(await prisma.student.count()).toBe(0);
      const second = await validated(w, 'STUDENTS', many(150));
      await approve(w, second).expect(200);
      await processor.next();
      await w.admin.client.post(`${w.base}/imports/${second.id}/cancel`).expect(200);
      await drain();
      expect(await job(w, second.id)).toMatchObject({ status: 'CANCELLED', created: 100 });
      expect(await prisma.student.count()).toBe(100);
    });

    it('rolls back the change when its audit record cannot be written', async () => {
      const w = await world();
      const ready = await validated(w, 'STUDENTS', many(2));
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValue(new Error('audit down'));
      await approve(w, ready).expect(500);
      await upload(w, 'STUDENTS', many(2)).expect(500);
      vi.restoreAllMocks();
      expect(await job(w, ready.id)).toMatchObject({ status: 'READY_FOR_REVIEW' });
      expect(await prisma.importJob.count()).toBe(1);
    });
  });

  describe('people and placements', () => {
    it('links guardians to several students without merging people who only share a name', async () => {
      const w = await world();
      await run(w, 'STUDENTS', csv('Admission number,First name,Last name', 'A1,Ama,Boateng', 'A2,Kofi,Boateng', 'A3,Yaa,Sarpong'));
      const file = csv(
        'Student admission number,First name,Last name,Phone,Relationship,Primary contact,Pays fees',
        'A1,Akosua,Boateng,0241000001,PARENT,yes,yes',
        'A1,Kwame,Boateng,0241000002,PARENT,no,no',
        'A2,Akosua,Boateng,0241000001,PARENT,yes,yes',
        'A3,Akosua,Boateng,0249999999,GUARDIAN,no,no',
        'ZZ,No,Student,0241000003,PARENT,no,no',
      );
      const ready = await validated(w, 'GUARDIANS', file);
      expect(ready.summary).toMatchObject({ create: 3, review: 1, invalid: 1 });
      expect(await messages(w, ready.id)).toMatch(/4: Links the person created from line 2/);
      await approve(w, ready).expect(200);
      await drain();
      expect(await prisma.person.count({ where: { lastName: 'Boateng', student: null } })).toBe(2);
      const akosua = await prisma.person.findFirstOrThrow({ where: { phone: '0241000001' }, include: { guardianOf: true } });
      expect(akosua.guardianOf).toHaveLength(2);
      expect(akosua.guardianOf.every((g) => g.isPrimaryContact && g.hasFinancialResponsibility)).toBe(true);
      const again = await validated(w, 'GUARDIANS', file);
      expect(again.summary).toMatchObject({ duplicate: 3, create: 0 });
      // The person with the same name but another number is linked or created only by decision.
      const [review] = await rowsOf(w, again.id, 'problems');
      await w.admin.client.patch(`${w.base}/imports/${again.id}/rows/${review.number}`).send({ decision: { action: 'USE', id: akosua.id } }).expect(200);
      await drain();
      await approve(w, await job(w, again.id)).expect(200);
      await drain();
      expect(await prisma.studentGuardian.count({ where: { personId: akosua.id } })).toBe(3);
    });

    it('imports staff without accounts, and past and current enrolments that agree with the structure', async () => {
      const w = await world();
      await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Science' }).expect(201);
      const before = await prisma.user.count();
      const staff = await run(w, 'STAFF', csv('Staff number,First name,Last name,Staff type,Departments,Status,Date left', 'T1,Efua,Ansah,TEACHING,Science,ACTIVE,', 'T2,Yaw,Darko,NON_TEACHING,,LEFT,2025-07-01'));
      expect(staff).toMatchObject({ status: 'COMPLETED', created: 2 });
      expect(await prisma.staff.findMany({ orderBy: { staffNumber: 'asc' } })).toMatchObject([{ userId: null, status: 'ACTIVE' }, { userId: null, status: 'LEFT' }]);
      expect(await prisma.user.count()).toBe(before);
      expect((await validated(w, 'STAFF', csv('Staff number,First name,Last name,Departments', 'T3,A,B,Nowhere'))).summary.invalid).toBe(1);

      await run(w, 'STUDENTS', csv('Admission number,First name,Last name', 'A1,Ama,Boateng'));
      const past = (await w.admin.client.post(`${w.base}/academic-years`).send({ name: '2025/2026', startDate: '2025-09-01', endDate: '2026-07-31' }).expect(201)).body;
      await migrator.query(`UPDATE academic_years SET status = 'COMPLETED' WHERE id = $1`, [past.id]);
      const file = csv('Admission number,Academic year,Class,Enrolled on,Status,Ended on', 'A1,2025/2026,Class B,2025-09-01,PROMOTED,2026-07-20', 'A1,2026/2027,Class A,2026-09-01,,', 'A1,2026/2027,Class B,2026-10-01,,', 'A1,2030/2031,Class A,2026-09-01,,');
      const createOnly = await validated(w, 'ENROLLMENTS', file);
      expect(createOnly.summary).toMatchObject({ create: 1, invalid: 2, conflict: 1 });
      const done = await run(w, 'ENROLLMENTS', file, { mode: 'HISTORICAL' });
      expect(done).toMatchObject({ created: 2, failed: 2 });
      const rows = await prisma.enrollment.findMany({ orderBy: { enrolledOn: 'asc' } });
      expect(rows.map((r) => [r.status, r.unitId])).toEqual([['PROMOTED', w.b.id], ['ACTIVE', w.a.id]]);
      expect(await prisma.enrollmentTransition.count()).toBe(2);
    });
  });

  describe('financial history', () => {
    it('imports charges and payments exactly once, without receipts, balances or notices', async () => {
      const w = await world();
      await pupils(w);
      await w.admin.client.get(`${w.base}/fees/payment-methods`).expect(200);
      const events = await prisma.notificationEvent.count();
      await run(w, 'FEE_CONFIGURATIONS', csv('Fee name,Academic year,Amount,Currency,Classes', 'Tuition,2026/2027,"1,500.00",GHS,Class A'));
      await run(w, 'FEE_ASSIGNMENTS', csv('Admission number,Academic year,Fee name,Amount,Date charged', 'A1,2026/2027,Tuition,1500.00,2026-09-02', 'A2,2026/2027,Old fee,0.30,2026-09-02'));
      expect(await prisma.feeAssignment.findMany({ orderBy: { amount: 'asc' } })).toMatchObject([{ feeConfigurationId: null, assignedOn: new Date('2026-09-02') }, { feeConfigurationId: expect.any(String) }]);

      const balance = (await upload(w, 'FEE_PAYMENTS', csv('Admission number,Academic year,Balance,Payment date,Payment method,Payment reference', 'A1,2026/2027,100,2026-09-05,Cash,R1')).expect(201)).body;
      expect(balance.mapping.fields.amount).toBeUndefined();
      await w.admin.client.put(`${w.base}/imports/${balance.id}/mapping`).send({ mapping: { fields: { ...balance.mapping.fields, amount: 'Balance' } }, mode: 'HISTORICAL', options: {} }).expect(400);

      const file = csv(
        'Admission number,Academic year,Amount,Currency,Payment date,Payment method,Payment reference,Original receipt number',
        'A1,2026/2027,1000.00,GHS,2026-09-10,Cash,R-1,OLD-77',
        'A1,2026/2027,600.00,GHS,2026-09-11,Cash,R-2,',
        'A2,2026/2027,0.10,,2026-09-10,Cash,R-3,',
        'A2,2026/2027,0.20,,2026-09-10,Cash,R-4,',
        'A2,2026/2027,0.01,,2026-09-10,Cash,R-5,',
        'A1,2026/2027,1.005,GHS,2026-09-10,Cash,R-6,',
        'A1,2026/2027,10,USD,2026-09-10,Cash,R-7,',
        'A1,2026/2027,10,GHS,2026-09-10,Cash,,',
        'A1,2026/2027,400,GHS,2030-01-01,Cash,R-8,',
      );
      const done = await run(w, 'FEE_PAYMENTS', file);
      expect(done).toMatchObject({ created: 3, failed: 6 });
      expect(await messages(w, done.id)).toMatch(/3: The payment is more than the 500\.00[\s\S]*6: The payment is more than the 0\.00[\s\S]*7: Amount[\s\S]*8: .*not converted[\s\S]*9: Payment reference is missing[\s\S]*10: .*future/);
      const payments = await prisma.feePayment.findMany({ orderBy: { reference: 'asc' } });
      expect(payments.map((p) => [p.amount.toFixed(2), p.reference, p.paidOn.toISOString().slice(0, 10)])).toEqual([['1000.00', 'R-1', '2026-09-10'], ['0.10', 'R-3', '2026-09-10'], ['0.20', 'R-4', '2026-09-10']]);
      expect(payments[0].notes).toBe('Original receipt: OLD-77');
      expect(await prisma.feeReceipt.count()).toBe(0);
      expect(await prisma.notificationEvent.count()).toBe(events);
      const again = await validated(w, 'FEE_PAYMENTS', file);
      expect(again.summary).toMatchObject({ duplicate: 3, create: 0 });
      expect(await prisma.feePayment.count()).toBe(3);
      await expect(migrator.query('UPDATE fee_payments SET amount = 1')).rejects.toThrow(/cannot be changed/);
      // A payment that was reversed is not quietly brought back.
      await w.admin.client.post(`${w.base}/fees/payments/${payments[0].id}/reverse`).send({ reason: 'Entered twice at source' }).expect((r) => expect([200, 201]).toContain(r.status));
      expect(await messages(w, (await validated(w, 'FEE_PAYMENTS', file)).id)).toMatch(/2: .*reversed/);
    });
  });

  describe('adapter inventory and repeats', () => {
    it('has exactly these adapters, policies and record permissions', async () => {
      const w = await world();
      const types = (await w.admin.client.get(`${w.base}/imports/types`).expect(200)).body as { type: string; modes: string[] }[];
      const registry = app.get(ImportRegistry);
      expect(types.map((t) => [t.type, t.modes.join(' '), registry.get(t.type as 'STAFF').permissions.join(' ')])).toEqual([
        ['STUDENTS', 'CREATE_ONLY SAFE_UPDATE', 'school.students.manage'],
        ['GUARDIANS', 'CREATE_ONLY SAFE_UPDATE', 'school.students.guardians.manage'],
        ['STAFF', 'CREATE_ONLY SAFE_UPDATE', 'school.staff.manage'],
        ['ENROLLMENTS', 'CREATE_ONLY HISTORICAL', 'school.enrollments.manage'],
        ['ATTENDANCE', 'HISTORICAL', 'school.attendance.mark school.attendance.registers.create school.attendance.scope.all'],
        ['EXAM_SCORES', 'HISTORICAL', 'school.exams.scores.enter school.exams.scope.all'],
        ['FEE_CONFIGURATIONS', 'CREATE_ONLY', 'school.fees.configurations.manage'],
        ['FEE_ASSIGNMENTS', 'CREATE_ONLY', 'school.fees.assignments.manage'],
        ['FEE_PAYMENTS', 'HISTORICAL', 'school.fees.payments.record'],
      ]);
    });

    it('recognises enrolments, fee configurations and fees charged that are already there', async () => {
      const w = await world();
      await pupils(w);
      const enrolments = csv('Admission number,Academic year,Class,Enrolled on', 'A1,2026/2027,Class A,2026-09-01');
      const fee = csv('Fee name,Academic year,Amount,Classes', 'Tuition,2026/2027,1500,Class A');
      const charge = csv('Admission number,Academic year,Fee name,Amount,Date charged', 'A1,2026/2027,Tuition,1500,2026-09-02');
      await run(w, 'FEE_CONFIGURATIONS', fee);
      await run(w, 'FEE_ASSIGNMENTS', charge);
      for (const [type, file] of [['ENROLLMENTS', enrolments], ['FEE_CONFIGURATIONS', fee], ['FEE_ASSIGNMENTS', charge]] as const) {
        expect((await validated(w, type, file)).summary, type).toMatchObject({ duplicate: 1, create: 0 });
      }
      expect((await validated(w, 'FEE_CONFIGURATIONS', csv('Fee name,Academic year,Amount,Classes', 'Tuition,2026/2027,1600,Class A'))).summary).toMatchObject({ conflict: 1 });
      expect((await validated(w, 'FEE_ASSIGNMENTS', csv('Admission number,Academic year,Fee name,Amount,Date charged', 'A1,2026/2027,Tuition,1600,2026-09-02'))).summary).toMatchObject({ conflict: 1 });
      expect([await prisma.enrollment.count(), await prisma.feeConfiguration.count(), await prisma.feeAssignment.count()]).toEqual([2, 1, 1]);
    });
  });

  describe('attendance and examination history', () => {
    it('keeps the school’s own meanings: a blank is an error, drafts stay drafts unless asked', async () => {
      const w = await world();
      await pupils(w);
      await w.admin.client.get(`${w.base}/attendance/settings`).expect(200);
      const events = await prisma.notificationEvent.count();
      const file = csv('Admission number,Date,Status,Remark', 'A1,2026-09-07,P,', 'A2,2026-09-07,A,Sick', 'A1,2026-09-08,,', 'A2,2026-09-08,Maybe,', 'A1,2026-09-12,P,', 'A1,2026-09-09,P,');
      const up = (await upload(w, 'ATTENDANCE', file).expect(201)).body;
      const mapping = { ...up.mapping, values: { status: { P: 'Present', A: 'Absent' } } };
      const done = await run(w, 'ATTENDANCE', file, { mapping, options: { submitRegisters: true } });
      expect(done).toMatchObject({ created: 3, failed: 3 });
      expect(await messages(w, done.id)).toMatch(/4: Attendance status is missing[\s\S]*5: "Maybe" is not one of[\s\S]*6: .*working day/);
      const registers = await prisma.attendanceRegister.findMany({ orderBy: { date: 'asc' }, include: { entries: true } });
      expect(registers.map((r) => [r.date.toISOString().slice(0, 10), r.status, r.responsibleStaffId])).toEqual([['2026-09-07', 'SUBMITTED', null], ['2026-09-09', 'DRAFT', null]]);
      expect(registers[1].entries.filter((e) => e.statusId === null)).toHaveLength(1); // the other pupil is not marked absent
      expect(await prisma.notificationEvent.count()).toBe(events);
      const again = await validated(w, 'ATTENDANCE', csv('Admission number,Date,Status', 'A1,2026-09-07,Present', 'A2,2026-09-07,Present'));
      expect(again.summary).toMatchObject({ duplicate: 1, conflict: 1 });
    });

    it('adds component scores only, never totals or approvals, and never over an existing score', async () => {
      const w = await world();
      await pupils(w);
      const c = w.admin.client;
      const maths = (await c.post(`${w.base}/subjects`).send({ name: 'Mathematics' }).expect(201)).body;
      await c.post(`${w.base}/subjects/${maths.id}/offerings`).send({ unitIds: [w.a.id] }).expect(201);
      const grading = (await c.post(`${w.base}/exams/grading-systems`).send({ name: 'Letters', bands: [{ label: 'F', minScore: 0 }, { label: 'P', minScore: 50 }] }).expect(201)).body;
      const exam = (await c.post(`${w.base}/exams/examinations`).send({ academicYearId: w.year.id, name: 'Term 1', gradingSystemId: grading.id, absentPolicy: 'INCOMPLETE', unitIds: [w.a.id], subjectIds: [] }).expect(201)).body;
      await c.post(`${w.base}/exams/examinations/${exam.id}/components`).send({ name: 'Paper', maxScore: 100, weight: 100 }).expect(201);
      const file = csv('Admission number,Academic year,Exam,Subject,Component,Score,State,Out of,Total,Grade', 'A1,2026/2027,Term 1,Mathematics,Paper,67.5,,100,99,A', 'A2,2026/2027,Term 1,Mathematics,Paper,,ABSENT,,,', 'A2,2026/2027,Term 1,Mathematics,Paper,,,,,');
      expect(await messages(w, (await validated(w, 'EXAM_SCORES', file)).id)).toMatch(/draft/);
      await c.post(`${w.base}/exams/examinations/${exam.id}/activate`).send({}).expect(200);
      const done = await run(w, 'EXAM_SCORES', file);
      expect(done).toMatchObject({ created: 2, failed: 1 });
      expect(await messages(w, done.id)).toMatch(/4: .*not zero/);
      expect((await prisma.examScore.findMany({ orderBy: { state: 'asc' } })).map((s) => [s.state, s.score?.toFixed(2) ?? null])).toEqual([['ENTERED', '67.50'], ['ABSENT', null]]);
      expect(await prisma.examResult.count()).toBe(0);
      const changed = await validated(w, 'EXAM_SCORES', csv('Admission number,Academic year,Exam,Subject,Component,Score,Out of', 'A1,2026/2027,Term 1,Mathematics,Paper,70,100', 'A1,2026/2027,Term 1,Mathematics,Paper,67.5,50', 'A2,2026/2027,Term 1,Mathematics,Paper,101,'));
      expect(changed.summary).toMatchObject({ conflict: 2, invalid: 1, create: 0 });
    });
  });

  describe('permissions and isolation', () => {
    it('needs the permission of the records as well as of imports, at every step including processing', async () => {
      const w = await world();
      const importer = await member(w.id, ALL.filter((k) => k !== 'school.students.manage'));
      expect((await upload(w, 'STUDENTS', many(2), importer).expect(403)).body.message).toContain('school.students.manage');
      const ready = await validated(w, 'STUDENTS', many(2));
      await importer.client.get(`${w.base}/imports/${ready.id}/rows`).expect(403);
      await importer.client.get(`${w.base}/imports/${ready.id}/errors.csv`).expect(403);
      await approve(w, ready, importer).expect(403);
      const noFees = await member(w.id, ALL.filter((k) => k !== 'school.fees.payments.record'));
      await upload(w, 'FEE_PAYMENTS', csv('a', 'b'), noFees).expect(403);

      await approve(w, ready).expect(200);
      await prisma.schoolRolePermission.deleteMany({ where: { schoolId: w.id, permission: 'school.students.manage' } });
      await drain();
      expect(await job(w, ready.id)).toMatchObject({ status: 'FAILED', error: expect.stringContaining('permissions') });
      expect(await prisma.student.count()).toBe(0);
    });

    it('writes nothing for a suspended school', async () => {
      const w = await world();
      const ready = await validated(w, 'STUDENTS', many(2));
      await approve(w, ready).expect(200);
      await prisma.school.update({ where: { id: w.id }, data: { status: 'SUSPENDED', statusBeforeSuspension: 'APPROVED' } });
      await drain();
      expect(await prisma.student.count()).toBe(0);
      expect((await prisma.importJob.findFirstOrThrow()).status).toBe('FAILED');
    });

    it('gives each route its own permission and each school only its own', async () => {
      const w = await world();
      const other = await world('Other School');
      const ready = await validated(w, 'STUDENTS', many(1));
      const template = (await w.admin.client.post(`${w.base}/imports/templates`).send({ type: 'STUDENTS', name: 'Ours', mapping: ready.mapping }).expect(201)).body.items[0];
      const exported = (await w.admin.client.post(`${w.base}/exports`).send({ kind: 'students', format: 'CSV' }).expect(201)).body;
      await exporter.next();
      const id = ready.id;
      const routes: [string, 'get' | 'post' | 'put' | 'patch' | 'delete', string, object?][] = [
        ['school.imports.read', 'get', '/imports'], ['school.imports.read', 'get', `/imports/${id}`], ['school.imports.read', 'get', '/imports/types'], ['school.imports.read', 'get', '/imports/templates'],
        ['school.imports.review', 'get', `/imports/${id}/rows`], ['school.imports.review', 'get', `/imports/${id}/errors.csv`],
        ['school.imports.manage', 'put', `/imports/${id}/mapping`, { mapping: ready.mapping, mode: 'CREATE_ONLY', options: {} }],
        ['school.imports.manage', 'patch', `/imports/${id}/rows/2`, { decision: null }],
        ['school.imports.approve', 'post', `/imports/${id}/approve`, { revision: 99, confirm: true }],
        ['school.imports.manage', 'post', `/imports/${id}/cancel`], ['school.imports.approve', 'post', `/imports/${id}/retry`],
        ['school.imports.templates.manage', 'delete', `/imports/templates/${template.id}`],
        ['school.exports.manage', 'get', '/exports'], ['school.exports.manage', 'get', `/exports/${exported.id}`], ['school.exports.download', 'get', `/exports/${exported.id}/file`],
      ];
      const nobody = await member(w.id, ['school.students.read']);
      for (const [permission, method, path, body] of routes) {
        await nobody.client[method](`${w.base}${path}`).send(body).expect(403);
        // Holding every other data permission is not enough.
        const without = await member(w.id, ALL.filter((k) => k !== permission));
        await without.client[method](`${w.base}${path}`).send(body).expect(403);
        if (path.includes(id) || path.includes(exported.id) || path.includes(template.id)) {
          await other.admin.client[method](`${other.base}${path}`).send(body).expect(404);
          await other.admin.client[method](`${w.base}${path}`).send(body).expect(404);
        }
      }
      expect((await other.admin.client.get(`${other.base}/imports`).expect(200)).body.total).toBe(0);
      expect((await other.admin.client.get(`${other.base}/imports/templates`).expect(200)).body.items).toEqual([]);
      await request(app.getHttpServer()).get(`${w.base}/exports/${exported.id}/file`).expect(401);
    });

    it('saves templates per school and says when the fields have changed since', async () => {
      const w = await world();
      const save = (name: string, fields: object) => w.admin.client.post(`${w.base}/imports/templates`).send({ type: 'STUDENTS', name, mapping: { fields } });
      await save('Old system', { firstName: 'FNAME' }).expect(201);
      await save('old SYSTEM', { firstName: 'Forename' }).expect(201);
      await save('Bad', { nope: 'x' }).expect(400);
      await migrator.query('UPDATE import_mapping_templates SET schema_version = 0, mapping = $1', [JSON.stringify({ fields: { firstName: 'Forename', gone: 'X' } })]);
      const { items } = (await w.admin.client.get(`${w.base}/imports/templates`).expect(200)).body;
      expect(items).toMatchObject([{ name: 'old SYSTEM', stale: true, mapping: { fields: { firstName: 'Forename' } } }]);
      expect(items[0].mapping.fields.gone).toBeUndefined();
      expect(await audits(w, 'IMPORT_TEMPLATE_CHANGED')).toHaveLength(2);
    });

    it('removes source files and row contents after the retention period, keeping the record', async () => {
      const w = await world();
      const done = await run(w, 'STUDENTS', many(1));
      const open = await validated(w, 'STUDENTS', many(3));
      expect(await processor.purge()).toBe(0);
      expect(await processor.purge(new Date(Date.now() + 91 * 86_400_000))).toBe(2);
      expect(await job(w, done.id)).toMatchObject({ status: 'COMPLETED', purged: true, created: 1 });
      expect(await job(w, open.id)).toMatchObject({ status: 'CANCELLED', purged: true });
      expect((await rowsOf(w, done.id))[0].values).toEqual({});
      expect(JSON.stringify(await prisma.importRow.findMany())).not.toContain('Number0');
      await w.admin.client.get(`${w.base}/imports/${done.id}/errors.csv`).expect(409);
    });
  });

  describe('exports', () => {
    const request_ = (w: World, body: object, who: Actor = w.admin) => who.client.post(`${w.base}/exports`).send(body);
    const file = (w: World, id: string, who: Actor = w.admin) =>
      who.client.get(`${w.base}/exports/${id}/file`).buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c)).on('end', () => done(null, Buffer.concat(chunks)));
      });
    async function make(w: World, body: object) {
      const made = (await request_(w, body).expect(201)).body;
      expect(made.status).toBe('QUEUED');
      await exporter.next();
      return (await w.admin.client.get(`${w.base}/exports/${made.id}`).expect(200)).body;
    }

    it('filters, neutralizes formulas, reads back into another school, audits and expires', async () => {
      const w = await world();
      await run(w, 'STUDENTS', csv('Admission number,First name,Last name,Phone,Status', 'A1,"=1+1",Boateng,+233241234567,ACTIVE', 'A2,Kofi,Mensah,,WITHDRAWN'));
      const all = await make(w, { kind: 'students', format: 'CSV' });
      expect(all).toMatchObject({ status: 'READY', records: 2 });
      const text = ((await file(w, all.id).expect(200)).body as Buffer).toString('utf8');
      expect(text).toContain("'=1+1");
      expect(text).toContain("'+233241234567");
      const filtered = await make(w, { kind: 'students', format: 'XLSX', filters: { status: 'ACTIVE' } });
      const sheet = readTable((await file(w, filtered.id).expect(200)).body as Buffer, 100);
      expect(sheet.rows).toHaveLength(1);
      expect(sheet.rows[0].cells[sheet.headers.indexOf('First name')]).toBe('=1+1');

      const other = await world('Other School');
      expect(await run(other, 'STUDENTS', Buffer.from(text))).toMatchObject({ status: 'COMPLETED', created: 2 });
      expect(await prisma.person.findFirst({ where: { schoolId: other.id, firstName: '=1+1' } })).toMatchObject({ phone: '+233241234567' });

      await request_(w, { kind: 'students', format: 'ZIP' }).expect(400);
      await request_(w, { kind: 'students', format: 'CSV', filters: { from: '2026-01-01' } }).expect(400);
      await request_(w, { kind: 'nothing', format: 'CSV' }).expect(400);
      for (const type of ['EXPORT_REQUESTED', 'EXPORT_GENERATED', 'EXPORT_DOWNLOADED']) expect((await audits(w, type)).length, type).toBeGreaterThan(0);
      await migrator.query(`UPDATE export_jobs SET expires_at = now() - interval '1 hour' WHERE id = $1`, [all.id]);
      await file(w, all.id).expect(409);
      expect(await exporter.purge()).toBe(1);
      expect((await w.admin.client.get(`${w.base}/exports/${all.id}`).expect(200)).body).toMatchObject({ status: 'EXPIRED', records: 2 });
    });

    it('covers every kind of record, each under its own module permissions', async () => {
      const w = await world();
      await pupils(w);
      const { items } = (await w.admin.client.get(`${w.base}/exports/kinds`).expect(200)).body;
      expect(items.map((k: { key: string }) => k.key)).toEqual(['students', 'guardians', 'staff', 'enrollments', 'fee_assignments', 'fee_payments', 'attendance', 'exam_scores', 'exam_results']);
      for (const { key } of items) expect(await make(w, { kind: key, format: 'CSV' }), key).toMatchObject({ status: 'READY' });
      const clerk = await member(w.id, ['school.exports.manage', 'school.exports.download', 'school.students.read', 'school.students.reports.read']);
      await request_(w, { kind: 'fee_payments', format: 'CSV' }, clerk).expect(403);
      await request_(w, { kind: 'FULL_SCHOOL', format: 'ZIP' }, clerk).expect(403);
      const mine = (await request_(w, { kind: 'students', format: 'CSV' }, clerk).expect(201)).body;
      // The permission goes before the file is made: it is not made.
      await prisma.schoolRolePermission.deleteMany({ where: { schoolId: w.id, permission: 'school.students.reports.read', schoolRole: { assignments: { some: { membershipId: clerk.membership.id } } } } });
      await exporter.next();
      expect((await prisma.exportJob.findUniqueOrThrow({ where: { id: mine.id } })).status).toBe('FAILED');
      await file(w, mine.id, clerk).expect(403);
    });

    it('refuses a file larger than the limits', async () => {
      const w = await world();
      await run(w, 'STUDENTS', many(201));
      expect(await make(w, { kind: 'students', format: 'CSV' })).toMatchObject({ status: 'FAILED', error: expect.stringContaining('200 rows') });
    });

    it('packages the whole school with relationships, documents and checksums, and nothing secret or foreign', async () => {
      const w = await world();
      await pupils(w);
      const other = await world('Rival School');
      await run(other, 'STUDENTS', csv('Admission number,First name,Last name', 'R1,Rival,Pupil'));
      const [student] = await prisma.student.findMany({ where: { schoolId: w.id }, take: 1 });
      const pdf = Buffer.from('%PDF-1.4 birth certificate');
      await w.admin.client.post(`${w.base}/students/${student.id}/documents`).query({ category: 'Birth certificate', title: 'Certificate', fileName: 'bc.pdf', issuedOn: '2015-01-01' }).set('Content-Type', 'application/pdf').send(pdf).expect(201);
      const made = await make(w, { kind: 'FULL_SCHOOL', format: 'ZIP' });
      expect(made).toMatchObject({ status: 'READY', label: 'Full school export' });
      const bytes = (await file(w, made.id).expect(200)).body as Buffer;
      const { ok, problems, manifest } = await verifyBytes(bytes);
      expect(problems).toEqual([]);
      expect(ok).toBe(true);
      expect(manifest).toMatchObject({ formatVersion: 1, school: { id: w.id, name: w.name }, recordCounts: { students: 2, enrollments: 2, people: 2, schools: 1 } });
      const entries = unzipSync(bytes);
      const text = Object.entries(entries).filter(([p]) => p.endsWith('.jsonl')).map(([, v]) => new TextDecoder().decode(v)).join('');
      expect(text).not.toMatch(/password|storage_key|token_hash/);
      expect(text).not.toContain(other.id);
      expect(text).not.toContain('Rival');
      expect(manifest!.documents).toMatchObject([{ owner: { table: 'student_documents' }, contentType: 'application/pdf', bytes: pdf.length }]);
      expect(Buffer.from(entries[manifest!.documents[0].path])).toEqual(pdf);
      expect(manifest!.files.find((f) => f.path === 'data/students/enrollments.jsonl')!.dependsOn).toEqual(expect.arrayContaining(['data/students/students.jsonl', 'data/academic/academic_years.jsonl']));
      expect(await audits(w, 'EXPORT_REQUESTED')).toMatchObject([{ metadata: { full: true } }]);
    });

    it('names the latest database schema in the package', () => {
      const latest = readdirSync(new URL('../prisma/migrations/', import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort((a, b) => a.localeCompare(b)).at(-1);
      expect(PACKAGE_SCHEMA).toBe(latest);
    });
  });
});
