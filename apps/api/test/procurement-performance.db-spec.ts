import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { ExportService } from '../src/data/export/export.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

/**
 * A school with many procurement requests. `PERF_REQUESTS` sets the number (default 2,000); each has three lines,
 * and those submitted have their history, decisions and messages. The time limit grows with the size.
 */
const REQUESTS = Number(process.env.PERF_REQUESTS ?? 2000);
const REQUESTERS = 200;
const LIMIT_MS = Math.max(5000, (5000 * REQUESTS) / 10_000);

describe('Procurement at school size', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    migrator = await connectMigrator();
    await truncateAll(migrator);
  });
  afterAll(async () => {
    await truncateAll(migrator);
    await migrator?.end();
    await app?.close();
  });

  it('answers lists, the dashboard, reports and exports in good time', async () => {
    const d = dataWorld(app);
    const w = await d.world('Large School');
    const approver = await d.member(w.id, ['school.profile.read', 'school.procurement.requests.approve', 'school.procurement.requests.reject', 'school.reports.export', 'school.notifications.history.read']);
    const users = Array.from({ length: REQUESTERS }, (_, i) => ({ email: `perf${i}@example.test`, fullName: `Requester ${i}`, passwordHash: 'unused', schoolId: w.id, emailVerifiedAt: new Date() }));
    await prisma.user.createMany({ data: users });
    const first = await d.member(w.id, ['school.profile.read', 'school.procurement.requests.create', 'school.procurement.requests.read_own']);

    const seed = (text: string) => migrator.query(text.replaceAll(':school', `'${w.id}'::uuid`).replaceAll(':approver', `'${approver.user.id}'::uuid`));
    await seed(`INSERT INTO school_memberships (id, user_id, school_id, updated_at) SELECT gen_random_uuid(), id, :school, now() FROM users WHERE school_id = :school AND email LIKE 'perf%'`);
    // Every account raises requests: the signed-in requester among them.
    await seed(`CREATE TEMP TABLE people_of AS SELECT row_number() OVER (ORDER BY (u.id = '${first.user.id}') DESC, u.id) - 1 AS n, u.id AS user_id, gen_random_uuid() AS staff FROM users u WHERE u.id = '${first.user.id}' OR (u.school_id = :school AND u.email LIKE 'perf%')`);
    await seed(`INSERT INTO staff (id, school_id, user_id, first_name, last_name, updated_at) SELECT staff, :school, user_id, 'Staff' || n, 'Family' || (n % 40), now() FROM people_of`);
    await seed(`INSERT INTO staff_departments (id, school_id, name, name_key, updated_at) SELECT gen_random_uuid(), :school, 'Department ' || g, 'department ' || g, now() FROM generate_series(1, 12) g`);
    await seed(`INSERT INTO procurement_categories (id, school_id, name, name_key, updated_at) SELECT gen_random_uuid(), :school, 'Category ' || g, 'category ' || g, now() FROM generate_series(1, 20) g`);
    await seed(`CREATE TEMP TABLE goods AS SELECT row_number() OVER () - 1 AS n, gen_random_uuid() AS id, c.id AS category FROM procurement_categories c, generate_series(1, 25) g WHERE c.school_id = :school`);
    await seed(`INSERT INTO procurement_items (id, school_id, category_id, name, name_key, unit, updated_at) SELECT id, :school, category, 'Item ' || n, 'item ' || n, 'each', now() FROM goods`);
    await seed(`INSERT INTO procurement_workflow_versions (id, school_id, version) VALUES (gen_random_uuid(), :school, 1)`);
    await seed(`INSERT INTO procurement_workflow_levels (id, school_id, version_id, position, name) SELECT gen_random_uuid(), :school, v.id, p, 'Level ' || p FROM procurement_workflow_versions v, generate_series(1, 3) p WHERE v.school_id = :school`);
    await seed(`UPDATE procurement_workflow_versions SET is_active = true, activated_at = now() WHERE school_id = :school`);

    // The database numbers and checks requests one at a time; its guards stand down while the history is staged.
    const guarded = ['procurement_requests', 'procurement_request_lines', 'procurement_decisions'];
    for (const table of guarded) await migrator.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    try {
      // In tens: 1 draft, 2 awaiting, 4 approved, 2 rejected, 1 cancelled, spread over two years.
      await seed(`CREATE TEMP TABLE made AS SELECT g AS number, gen_random_uuid() AS id, p.staff, p.user_id,
          (ARRAY['DRAFT','SUBMITTED','SUBMITTED','APPROVED','APPROVED','APPROVED','APPROVED','REJECTED','REJECTED','CANCELLED'])[1 + g % 10] AS status,
          now() - ((${REQUESTS} - g) * (interval '730 days' / ${REQUESTS})) - interval '1 day' AS at
        FROM generate_series(1, ${REQUESTS}) g JOIN people_of p ON p.n = (g / 10) % ${REQUESTERS + 1}`);
      await seed(`INSERT INTO procurement_requests (id, school_id, number, requester_staff_id, requester_user_id, department_id, priority, reason, currency, status, workflow_version_id, current_level, submitted_at, decided_at, cancelled_at, created_at, updated_at)
        SELECT m.id, :school, m.number, m.staff, m.user_id,
          (SELECT id FROM staff_departments WHERE school_id = :school ORDER BY name OFFSET (m.number % 12) LIMIT 1),
          (ARRAY['NORMAL','HIGH','URGENT'])[1 + m.number % 3]::procurement_priority, 'Supplies for term ' || m.number, 'GHS', m.status::procurement_request_status,
          CASE WHEN m.status NOT IN ('DRAFT','CANCELLED') THEN v.id END,
          CASE WHEN m.status = 'SUBMITTED' THEN 1 + m.number % 3 WHEN m.status = 'APPROVED' THEN 3 WHEN m.status = 'REJECTED' THEN 1 END,
          CASE WHEN m.status NOT IN ('DRAFT','CANCELLED') THEN m.at + interval '1 hour' END,
          CASE WHEN m.status IN ('APPROVED','REJECTED') THEN m.at + interval '12 hours' END,
          CASE WHEN m.status = 'CANCELLED' THEN m.at + interval '12 hours' END, m.at, m.at + interval '12 hours'
        FROM made m, procurement_workflow_versions v WHERE v.school_id = :school`);
      await seed(`INSERT INTO procurement_request_lines (id, school_id, request_id, position, item_id, description, unit, quantity, estimated_unit_cost, updated_at)
        SELECT gen_random_uuid(), :school, m.id, l, g.id, 'Thing ' || ((m.number * 3 + l) % 700), 'each', 1 + (m.number + l) % 9, ((m.number * 7 + l) % 50000) / 100.0, now()
        FROM made m CROSS JOIN generate_series(1, 3) l LEFT JOIN goods g ON l < 3 AND g.n = (m.number + l) % 500`);
      await seed(`INSERT INTO procurement_decisions (id, school_id, request_id, level, decision, comment, decided_by_user_id, decided_at)
        SELECT gen_random_uuid(), :school, m.id, l, CASE WHEN m.status = 'REJECTED' THEN 'REJECTED' ELSE 'APPROVED' END::procurement_decision_kind, 'Noted', :approver, m.at + (l * interval '2 hours')
        FROM made m JOIN procurement_requests r ON r.id = m.id CROSS JOIN generate_series(1, 3) l
        WHERE (m.status = 'APPROVED') OR (m.status = 'REJECTED' AND l = 1) OR (m.status = 'SUBMITTED' AND l < r.current_level)`);
    } finally {
      for (const table of guarded) await migrator.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    }
    await seed(`INSERT INTO procurement_request_counters (school_id, last_number) VALUES (:school, ${REQUESTS})`);
    await seed(`INSERT INTO audit_events (id, type, school_id, actor_user_id, occurred_at, metadata)
      SELECT gen_random_uuid(), (CASE e WHEN 4 THEN 'PROCUREMENT_REQUEST_SUBMITTED' WHEN 5 THEN 'PROCUREMENT_REQUEST_DECIDED' ELSE 'PROCUREMENT_REQUEST_CHANGED' END)::audit_event_type, :school, m.user_id, m.at,
        jsonb_build_object('requestId', m.id, 'action', (ARRAY['created','line_added','line_added','submitted','approved'])[e])
      FROM made m, generate_series(1, 5) e`);
    await seed(`INSERT INTO notification_events (id, school_id, type, dedupe_key, payload, status, processed_at)
      SELECT gen_random_uuid(), :school, 'procurement.awaiting_approval', 'procurement.awaiting_approval:' || m.id || ':1',
        jsonb_build_object('refs', jsonb_build_object('requestId', m.id, 'requesterUserId', m.user_id), 'vars', '{}'::jsonb), 'PROCESSED', now() FROM made m WHERE m.status <> 'DRAFT'`);
    await seed(`INSERT INTO notifications (id, school_id, event_id, event_type, category, recipient_type, recipient_ref_id, recipient_user_id, recipient_name, title, body, in_app)
      SELECT gen_random_uuid(), :school, e.id, e.type, 'PROCUREMENT', 'USER', :approver, :approver, 'Approver', 'Waiting', 'A request is waiting', true FROM notification_events e WHERE e.school_id = :school`);
    await seed(`INSERT INTO notification_deliveries (id, school_id, notification_id, channel, status, subject, body, updated_at)
      SELECT gen_random_uuid(), :school, n.id, c::notification_channel, 'DELIVERED', n.title, n.body, now() FROM notifications n, unnest(ARRAY['IN_APP','EMAIL']) c WHERE n.school_id = :school`);
    await seed('ANALYZE');

    const size = (await migrator.query<{ requests: number; lines: number; decisions: number; audit: number; notifications: number }>(`SELECT
      (SELECT COUNT(*) FROM procurement_requests)::int AS requests, (SELECT COUNT(*) FROM procurement_request_lines)::int AS lines, (SELECT COUNT(*) FROM procurement_decisions)::int AS decisions,
      (SELECT COUNT(*) FROM audit_events)::int AS audit, (SELECT COUNT(*) FROM notifications)::int AS notifications`)).rows[0];
    process.stdout.write(`PERF size ${JSON.stringify(size)}\n`);

    const c = approver.client;
    const base = `${w.base}/procurement`;
    const timed = async (label: string, path: string, client = c) => {
      const started = performance.now();
      const body = (await client.get(path).expect(200)).body;
      const ms = Math.round(performance.now() - started);
      process.stdout.write(`PERF ${label} ${ms} ms\n`);
      expect(ms, label).toBeLessThan(LIMIT_MS);
      return body;
    };
    const newest = await timed('list: all, first page', `${base}/school-requests`);
    expect(newest.total).toBe(REQUESTS);
    await timed('list: awaiting', `${base}/school-requests?status=SUBMITTED`);
    await timed('list: recently active', `${base}/school-requests?sort=activity`);
    await timed('list: search item', `${base}/school-requests?search=thing%20512`);
    await timed('list: search person', `${base}/school-requests?search=Family7`);
    await timed('list: date range and priority', `${base}/school-requests?priority=URGENT&createdFrom=2026-01-01&createdTo=2026-06-30`);
    await timed('list: last page', `${base}/school-requests?pageSize=100&page=${Math.floor(REQUESTS / 100)}`);
    await timed('list: own', `${base}/requests`, first.client);
    const one = newest.items[1].id as string;
    await timed('detail with history', `${base}/requests/${one}`);
    await timed('messages of a request', `${base}/requests/${one}/notifications`);
    await timed('inbox', `/me/notifications?topic=procurement`);
    const board = await timed('dashboard: school', `${base}/dashboard`);
    expect(board.counts.total).toBe(REQUESTS);
    await timed('dashboard: filtered', `${base}/dashboard?priority=URGENT&from=2026-01-01`);
    await timed('dashboard: own', `${base}/dashboard`, first.client);
    for (const key of ['requests', 'status', 'pending', 'approvals', 'value', 'requesters']) {
      await timed(`report: ${key}`, `${w.base}/reporting/reports/procurement-${key}/results`);
    }
    await timed('report: requests searched', `${w.base}/reporting/reports/procurement-requests/results?search=thing%20512`);

    const exporter = app.get(ExportService);
    for (const [key, format] of [['requests', 'CSV'], ['requests', 'XLSX'], ['approvals', 'CSV']]) {
      const before = process.memoryUsage().rss;
      let peak = before;
      const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 50);
      const started = performance.now();
      const job = (await c.post(`${w.base}/reporting/reports/procurement-${key}/exports`).send({ format }).expect(201)).body as { id: string };
      while (await exporter.next());
      clearInterval(sampler);
      const done = ((await c.get(`${w.base}/reporting/exports`).expect(200)).body.items as { id: string; status: string; records: number; sizeBytes: number; error: string | null }[]).find((j) => j.id === job.id)!;
      process.stdout.write(`PERF export: ${key} ${format} ${done.status} ${done.records ?? 0} rows, ${((done.sizeBytes ?? 0) / 1048576).toFixed(1)} MiB, ${Math.round(performance.now() - started)} ms, memory +${Math.round((peak - before) / 1048576)} MiB${done.error ? ` (${done.error})` : ''}` + '\n');
    }
  }, 900_000);
});
