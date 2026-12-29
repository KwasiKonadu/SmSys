import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import request from 'supertest';
import { inject } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp, truncateAll } from './support/test-app.js';

describe('Database', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  // Used only to inspect and prepare what the application role cannot.
  let migrator: pg.Client;

  // Other test files leave rows that reference schools, so reset as the owner.
  const cleanDatabase = () => truncateAll(migrator);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);

    // Refuse to write anywhere but the throwaway database, as anyone else.
    const [session] = await prisma.$queryRaw<
      { database: string; role: string }[]
    >`SELECT current_database() AS database, current_user::text AS role`;
    expect(session).toEqual({
      database: new URL(inject('appDatabaseUrl')).pathname.slice(1),
      role: 'smsys_app',
    });

    migrator = new pg.Client({
      connectionString: inject('migratorDatabaseUrl'),
    });
    await migrator.connect();
    await cleanDatabase();
  });

  afterEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  it('has every migration applied', async () => {
    const { rows } = await migrator.query<{ migration_name: string }>(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY 1',
    );

    expect(rows.map((row) => row.migration_name)).toEqual([
      expect.stringMatching(/_init$/),
      expect.stringMatching(/_runtime_grants$/),
      expect.stringMatching(/_identity_and_access$/),
      expect.stringMatching(/_login_protection$/),
      expect.stringMatching(/_school_onboarding$/),
      expect.stringMatching(/_document_storage_references$/),
      expect.stringMatching(/_document_content_removed$/),
      expect.stringMatching(/_school_configuration$/),
      expect.stringMatching(/_staff_management$/),
      expect.stringMatching(/_student_management$/),
      expect.stringMatching(/_student_fees$/),
      expect.stringMatching(/_attendance$/),
      expect.stringMatching(/_examinations$/),
      expect.stringMatching(/_exam_overall_grading$/),
      expect.stringMatching(/_notifications$/),
      expect.stringMatching(/_contact_preferences$/),
      expect.stringMatching(/_data_import_export$/),
      expect.stringMatching(/_reporting$/),
      expect.stringMatching(/_foundation_hardening$/),
      expect.stringMatching(/_account_lifecycle$/),
      expect.stringMatching(/_school_slug$/),
      expect.stringMatching(/_school_accounts$/),
      expect.stringMatching(/_enrollment_electives$/),
      expect.stringMatching(/_exam_types$/),
      expect.stringMatching(/_fixed_messages$/),
      expect.stringMatching(/_procurement$/),
      expect.stringMatching(/_procurement_permission_approval$/),
      expect.stringMatching(/_procurement_catalogue$/),
      expect.stringMatching(/_procurement_submission$/),
      expect.stringMatching(/_procurement_priority$/),
      expect.stringMatching(/_procurement_history_index$/),
    ]);
  });

  it('creates and retrieves a school', async () => {
    const created = await prisma.school.create({
      data: { name: 'Test School' },
    });

    const found = await prisma.school.findUniqueOrThrow({
      where: { id: created.id },
    });

    expect(found).toEqual(created);
    expect(found.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(found.createdAt).toBeInstanceOf(Date);
    expect(found.updatedAt).toBeInstanceOf(Date);
  });

  it('updates and deletes a school', async () => {
    const { id } = await prisma.school.create({ data: { name: 'Before' } });

    const updated = await prisma.school.update({
      where: { id },
      data: { name: 'After' },
    });
    await prisma.school.delete({ where: { id } });

    expect(updated.name).toBe('After');
    expect(await prisma.school.findUnique({ where: { id } })).toBeNull();
  });

  it.each([
    'CREATE TABLE intruder (id int)',
    'ALTER TABLE schools ADD COLUMN intruder int',
    'DROP TABLE schools',
    'TRUNCATE TABLE schools',
    'CREATE SCHEMA intruder',
    'CREATE DATABASE smsys_test_intruder',
    'SELECT * FROM _prisma_migrations',
    'INSERT INTO _prisma_migrations (id, checksum, migration_name) VALUES (\'x\', \'x\', \'x\')',
    'UPDATE _prisma_migrations SET checksum = checksum',
    'DELETE FROM _prisma_migrations',
    'DROP TABLE _prisma_migrations',
  ])('refuses the application role: %s', async (statement) => {
    await expect(prisma.$executeRawUnsafe(statement)).rejects.toThrow(
      /permission denied|must be owner/,
    );
  });

  it('refuses to let the application role drop a database', async () => {
    await expect(
      prisma.$executeRawUnsafe(
        `DROP DATABASE "${inject('decoyDatabaseName')}"`,
      ),
    ).rejects.toThrow(/must be owner/);
  });

  it('grants the application role access to future tables', async () => {
    await migrator.query('CREATE TABLE future_records (id serial, note text)');
    try {
      await prisma.$executeRawUnsafe(
        "INSERT INTO future_records (note) VALUES ('a')",
      );
      await prisma.$executeRawUnsafe("UPDATE future_records SET note = 'b'");
      await prisma.$executeRawUnsafe('DELETE FROM future_records');
      await expect(
        prisma.$executeRawUnsafe('TRUNCATE future_records'),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await migrator.query('DROP TABLE future_records');
    }
  });

  describe('identity tables', () => {
    const ids = {
      user: '019a0000-0000-7000-8000-000000000001',
    };

    afterEach(async () => {
      await migrator.query('TRUNCATE users, schools RESTART IDENTITY CASCADE');
    });

    const insertUser = (email: string) =>
      prisma.$executeRawUnsafe(
        `INSERT INTO users (id, full_name, email, password_hash, updated_at) VALUES ('${ids.user}', 'U', '${email}', 'x', now())`,
      );

    it.each(['Upper@Example.test', ' padded@example.test', ''])(
      'rejects the unnormalised email %j',
      async (email) => {
        await expect(insertUser(email)).rejects.toThrow(/users_email_normalised_check|violates check/);
      },
    );

    it('keeps email addresses unique', async () => {
      await insertUser('same@example.test');

      await expect(
        prisma.$executeRawUnsafe(
          `INSERT INTO users (id, full_name, email, password_hash, updated_at) VALUES ('019a0000-0000-7000-8000-000000000002', 'U', 'same@example.test', 'x', now())`,
        ),
      ).rejects.toThrow(/unique/i);
    });

    it('lets the application role add to the audit log but never change it', async () => {
      await prisma.auditEvent.create({ data: { type: 'LOGIN_FAILED' } });

      expect(await prisma.auditEvent.count()).toBe(1);
      for (const statement of [
        "UPDATE audit_events SET type = 'LOGOUT'",
        'DELETE FROM audit_events',
        'TRUNCATE audit_events',
      ]) {
        await expect(prisma.$executeRawUnsafe(statement)).rejects.toThrow(/permission denied/);
      }
    });

    it('gives the application role data access, and nothing more, on every new table', async () => {
      const { rows } = await migrator.query<{ table_name: string; privileges: string[] }>(`
        SELECT c.relname AS table_name,
               array(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
                     WHERE has_table_privilege('smsys_app', c.oid, p)) AS privileges
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`);

      const byTable = Object.fromEntries(rows.map((r) => [r.table_name, r.privileges]));
      expect(byTable['_prisma_migrations']).toEqual([]);
      expect(byTable['audit_events']).toEqual(['SELECT', 'INSERT']);
      // Attempts are added, counted and deleted, never edited.
      expect(byTable['login_failures']).toEqual(['SELECT', 'INSERT', 'DELETE']);
      // Money is recorded, never edited: payments, receipts, reversals, corrections and fee assignments are insert-only
      // (an assignment's one column update, the mark that a correction replaced it, is granted on that column alone).
      const financial = ['fee_payments', 'fee_receipts', 'fee_payment_reversals', 'fee_assignment_corrections', 'fee_assignments'];
      for (const table of financial) expect(byTable[table], table).toEqual(['SELECT', 'INSERT']);
      // Attendance corrections and reopenings are kept the same way.
      const attendanceHistory = ['attendance_corrections', 'attendance_reopenings'];
      for (const table of attendanceHistory) expect(byTable[table], table).toEqual(['SELECT', 'INSERT']);
      const examHistory = ['grading_versions', 'grade_bands', 'exam_result_corrections'];
      for (const table of examHistory) expect(byTable[table], table).toEqual(['SELECT', 'INSERT']);
      // An overall result is recorded and changed only by a correction; it is never deleted.
      expect(byTable['exam_overall_results']).toEqual(['SELECT', 'INSERT', 'UPDATE']);
      // Notification delivery attempts and contact preference changes are insert-only; events, notifications and deliveries are never deleted.
      const notificationHistory = ['notification_delivery_attempts', 'notification_contact_preference_changes'];
      for (const table of notificationHistory) expect(byTable[table], table).toEqual(['SELECT', 'INSERT']);
      const notificationKept = ['notification_events', 'notifications', 'notification_deliveries', 'notification_contact_preferences'];
      for (const table of notificationKept) expect(byTable[table], table).toEqual(['SELECT', 'INSERT', 'UPDATE']);
      // Imports and exports are a record of what was done: never deleted, and their history never edited.
      for (const table of ['import_jobs', 'import_rows', 'export_jobs']) expect(byTable[table], table).toEqual(['SELECT', 'INSERT', 'UPDATE']);
      expect(byTable['import_events']).toEqual(['SELECT', 'INSERT']);
      // A transfer offer is resolved, never removed.
      expect(byTable['primary_admin_transfers']).toEqual(['SELECT', 'INSERT', 'UPDATE']);
      // A procurement decision is made once.
      expect(byTable['procurement_decisions']).toEqual(['SELECT', 'INSERT']);
      const dataKept = ['import_jobs', 'import_rows', 'export_jobs', 'import_events'];
      const special = [...dataKept, '_prisma_migrations', 'audit_events', 'login_failures', ...financial, ...attendanceHistory, ...examHistory, 'exam_overall_results', ...notificationHistory, ...notificationKept, 'primary_admin_transfers', 'procurement_decisions'];
      for (const table of Object.keys(byTable).filter((t) => !special.includes(t))) {
        expect(byTable[table], table).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
      }
      expect(Object.keys(byTable)).toEqual(
        expect.arrayContaining(['users', 'sessions', 'login_failures', 'school_memberships', 'platform_roles', 'school_roles', 'school_role_assignments']),
      );
    });
  });

  it('removes test data on cleanup', async () => {
    await prisma.school.create({ data: { name: 'Temporary School' } });

    await cleanDatabase();

    expect(await prisma.school.count()).toBe(0);
  });

  it('reports ready when the database is reachable', async () => {
    await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200, { status: 'ok', checks: { database: 'up', storage: 'up' } });
  });

  it('reports not ready, without details, when it is unreachable', async () => {
    const offline = await createTestApp({
      DATABASE_URL: 'postgresql://someone:s3cret@127.0.0.1:1/none',
    });

    try {
      await request(offline.getHttpServer())
        .get('/health/ready')
        .expect(503, { status: 'error', checks: { database: 'down', storage: 'up' } });
      await request(offline.getHttpServer()).get('/health').expect(200);
    } finally {
      await offline.close();
    }
  });
});
