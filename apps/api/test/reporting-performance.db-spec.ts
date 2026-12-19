import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { ExportService } from '../src/data/export/export.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

/**
 * A large school: 50 students to a class, 120 days of attendance, two payments each. `PERF_STUDENTS` sets the
 * size (default 3,000); the time limit grows with it.
 */
const STUDENTS = Number(process.env.PERF_STUDENTS ?? 3000);
const CLASSES = Math.ceil(STUDENTS / 50);
const LIMIT_MS = Math.max(5000, (5000 * STUDENTS) / 3000);
describe('Reports at school size', () => {
  let app: NestExpressApplication;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await createTestApp();
    app.get(PrismaService);
    migrator = await connectMigrator();
    await truncateAll(migrator);
  });
  afterAll(async () => {
    await truncateAll(migrator);
    await migrator?.end();
    await app?.close();
  });

  it('answers the overview and the large reports quickly', async () => {
    const d = dataWorld(app);
    const w = await d.world('Large School');
    const c = w.admin.client;
    const kind = (await c.post(`${w.base}/structure/kinds`).send({ name: 'Class' }).expect(201)).body;
    for (let i = 1; i <= CLASSES; i++) await c.post(`${w.base}/structure/units`).send({ kindId: kind.id, name: `Class ${String(i).padStart(3, '0')}` }).expect(201);
    await c.get(`${w.base}/attendance/settings`).expect(200);
    await c.get(`${w.base}/fees/payment-methods`).expect(200);
    const seed = (text: string) => migrator.query(text.replaceAll(':school', `'${w.id}'::uuid`).replaceAll(':year', `'${w.year.id}'::uuid`).replaceAll(':user', `'${w.admin.user.id}'::uuid`));
    await seed(`CREATE TEMP TABLE pupils AS SELECT n, gen_random_uuid() AS person, gen_random_uuid() AS student, gen_random_uuid() AS enrollment, gen_random_uuid() AS assignment,
      (SELECT id FROM structure_units WHERE school_id = :school ORDER BY name OFFSET (n % ${CLASSES}) LIMIT 1) AS unit FROM generate_series(1, ${STUDENTS}) n`);
    await seed(`INSERT INTO people (id, school_id, first_name, last_name, updated_at) SELECT person, :school, 'Pupil' || n, 'Family' || (n % 200), now() FROM pupils`);
    await seed(`INSERT INTO students (id, school_id, person_id, admission_number, admission_key, status, registered_on, updated_at) SELECT student, :school, person, 'P-' || n, 'p-' || n, 'ACTIVE', date '2026-09-01', now() FROM pupils`);
    await seed(`INSERT INTO enrollments (id, school_id, student_id, academic_year_id, unit_id, status, enrolled_on, updated_at) SELECT enrollment, :school, student, :year, unit, 'ACTIVE', date '2026-09-01', now() FROM pupils`);
    await seed(`INSERT INTO fee_assignments (id, school_id, student_id, enrollment_id, academic_year_id, unit_id, academic_year_name, unit_name, description, amount, currency, assigned_on, assigned_by_user_id)
      SELECT assignment, :school, student, enrollment, :year, unit, '2026/2027', 'Class', 'Tuition', 1000, 'GHS', date '2026-09-02', :user FROM pupils`);
    await seed(`INSERT INTO fee_payments (id, school_id, assignment_id, enrollment_id, amount, currency, paid_on, method_id, method_name, recorded_by_user_id)
      SELECT gen_random_uuid(), :school, assignment, enrollment, 250, 'GHS', date '2026-09-01' + (n % 90) + t, (SELECT id FROM fee_payment_methods WHERE school_id = :school LIMIT 1), 'Cash', :user FROM pupils, generate_series(1, 2) t`);
    await seed(`INSERT INTO attendance_registers (id, school_id, academic_year_id, unit_id, date, status, created_by_user_id, submitted_by_user_id, submitted_at, updated_at)
      SELECT gen_random_uuid(), :school, :year, u.id, date '2026-09-01' + day, 'SUBMITTED', :user, :user, now(), now() FROM structure_units u, generate_series(0, 119) day WHERE u.school_id = :school`);
    await seed(`INSERT INTO attendance_entries (id, school_id, register_id, academic_year_id, unit_id, enrollment_id, student_id, status_id, status_name, counts_as, recorded_by_user_id, recorded_at)
      SELECT gen_random_uuid(), :school, r.id, :year, r.unit_id, p.enrollment, p.student, s.id, s.name, s.counts_as, :user, now()
      FROM attendance_registers r JOIN pupils p ON p.unit = r.unit_id JOIN attendance_statuses s ON s.school_id = r.school_id AND s.name = CASE WHEN (p.n + extract(day FROM r.date)::int) % 11 = 0 THEN 'Absent' ELSE 'Present' END
      WHERE r.school_id = :school`);
    await seed('ANALYZE');

    const timed = async (path: string) => {
      const started = performance.now();
      const body = (await c.get(`${w.base}${path}`).expect(200)).body;
      const ms = Math.round(performance.now() - started);
      console.log(`PERF ${path} ${ms} ms`);
      expect(ms, path).toBeLessThan(LIMIT_MS);
      return body;
    };
    const board = await timed('/dashboard');
    expect(board.students.currentEnrollments).toBe(STUDENTS);
    expect(board.fees.totals[0]).toMatchObject({ assigned: `${STUDENTS * 1000}.00`, paid: `${STUDENTS * 500}.00` });
    for (const key of ['student-directory', 'fee-assignments', 'fee-payments', 'attendance-by-class', 'attendance-repeated-absences', 'enrollment-by-unit', 'attendance-student-history?student=P-7']) {
      const [name, query] = key.split('?');
      await timed(`/reporting/reports/${name}/results${query ? `?${query}` : ''}`);
    }
    expect((await migrator.query('SELECT count(*)::int AS n FROM attendance_entries')).rows[0].n).toBe(STUDENTS * 120);

    for (const path of ['/students', '/fees/assignments?academicYearId=' + w.year.id, '/fees/payments', '/attendance/registers']) {
      const started = performance.now();
      await c.get(`${w.base}${path}`).expect(200);
      console.log(`PERF list ${path.split('?')[0]} ${Math.round(performance.now() - started)} ms`);
    }
    // The whole school as a package: rows from cursors, so this should cost time and disk rather than memory.
    const before = process.memoryUsage().rss;
    let peak = before;
    const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 100);
    const started = performance.now();
    await c.post(`${w.base}/exports`).send({ kind: 'FULL_SCHOOL', format: 'ZIP' }).expect(201);
    const exporter = app.get(ExportService);
    while (await exporter.next());
    clearInterval(sampler);
    const [job] = (await c.get(`${w.base}/exports`).expect(200)).body.items;
    expect(job.status, job.error).toBe('READY');
    console.log(`PERF full export ${job.status} ${Math.round(performance.now() - started)} ms, ${Math.round(job.sizeBytes / 1048576)} MiB, memory +${Math.round((peak - before) / 1048576)} MiB${job.error ? `, ${job.error}` : ''}`);
  }, 900_000);
});
