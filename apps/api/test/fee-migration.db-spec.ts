import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { inject } from 'vitest';

const MIGRATIONS = new URL('../prisma/migrations/', import.meta.url);
const names = () =>
  readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
const sqlOf = (name: string) => readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS), 'utf8');

/**
 * Upgrading a database that already has schools. A scratch database is taken to
 * the migration before school configuration, given schools (one approved from a
 * registration, one with none), and the migration is applied.
 */
describe('Upgrading existing schools to student fees', () => {
  const admin = new URL(inject('adminDatabaseUrl'));
  const migratorLogin = new URL(inject('migratorDatabaseUrl'));
  const name = `smsys_test_fee_${randomBytes(5).toString('hex')}`;
  const urlOf = (login: URL) => {
    const url = new URL(admin);
    url.username = login.username;
    url.password = login.password;
    url.pathname = `/${name}`;
    return url.href;
  };
  const target = names().find((n) => n.endsWith('_student_fees'))!;
  let db: pg.Client;

  beforeAll(async () => {
    const root = new pg.Client({ connectionString: admin.href });
    await root.connect();
    await root.query(`CREATE DATABASE "${name}"`);
    await root.end();
    const owner = new pg.Client({ connectionString: urlOf(admin) });
    await owner.connect();
    await owner.query('GRANT USAGE, CREATE ON SCHEMA public TO smsys_migrator WITH GRANT OPTION');
    await owner.end();

    db = new pg.Client({ connectionString: urlOf(migratorLogin) });
    await db.connect();
    for (const migration of names().filter((n) => n < target)) await db.query(sqlOf(migration));
  });

  afterAll(async () => {
    await db?.end();
    const root = new pg.Client({ connectionString: admin.href });
    await root.connect();
    await root.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await root.end();
  });

  it('grants the fee permissions and default payment methods to existing administrator roles only, and leaves other roles as they were', async () => {
    const school = async (label: string) =>
      (await db.query<{ id: string }>(`INSERT INTO schools (id, name, updated_at) VALUES (gen_random_uuid(), $1, now()) RETURNING id`, [label])).rows[0].id;
    const [one, two] = [await school('One'), await school('Two')];
    const role = async (schoolId: string, key: string) => {
      const id = (await db.query<{ id: string }>(
        `INSERT INTO school_roles (id, school_id, key, name, updated_at) VALUES (gen_random_uuid(), $1, $2, $2, now()) RETURNING id`, [schoolId, key],
      )).rows[0].id;
      await db.query(`INSERT INTO school_role_permissions (school_id, school_role_id, permission) VALUES ($1, $2, 'school.profile.read')`, [schoolId, id]);
    };
    await role(one, 'school_admin');
    await role(one, 'bursar');
    await role(two, 'school_admin');

    await db.query(sqlOf(target));

    const granted = async (schoolId: string, key: string) =>
      (await db.query<{ permission: string }>(
        `SELECT p.permission FROM school_role_permissions p JOIN school_roles r ON r.id = p.school_role_id
         WHERE r.school_id = $1 AND r.key = $2 AND p.permission LIKE 'school.fees.%'`, [schoolId, key],
      )).rows.map((r) => r.permission).sort((a, b) => a.localeCompare(b));
    const expected = [
      'school.fees.configurations.read', 'school.fees.configurations.manage', 'school.fees.assignments.read', 'school.fees.assignments.manage',
      'school.fees.payments.read', 'school.fees.payments.record', 'school.fees.payments.reverse', 'school.fees.receipts.read',
      'school.fees.reports.read', 'school.fees.export', 'school.fees.history.read',
    ].sort((a, b) => a.localeCompare(b));
    expect(await granted(one, 'school_admin')).toEqual(expected);
    expect(await granted(two, 'school_admin')).toEqual(expected);
    expect(await granted(one, 'bursar')).toEqual([]);
    const total = await db.query(`SELECT count(*)::int AS n FROM school_role_permissions p JOIN school_roles r ON r.id = p.school_role_id WHERE r.key = 'bursar'`);
    expect(total.rows[0].n).toBe(1);
    // Every existing school starts with the default payment methods.
    for (const id of [one, two]) {
      const methods = await db.query<{ name: string }>(`SELECT name FROM fee_payment_methods WHERE school_id = $1 ORDER BY sort_order`, [id]);
      expect(methods.rows.map((m) => m.name)).toEqual(['Cash', 'Bank transfer', 'Mobile money', 'Other']);
    }
  });
});
