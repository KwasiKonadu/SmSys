import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { inject } from 'vitest';
import { ProcurementPermissions } from '../src/access/permissions/procurement.permissions.js';
import { STANDARD_ROLES } from '../src/schools/standard-roles.js';

const MIGRATIONS = new URL('../prisma/migrations/', import.meta.url);
const names = () =>
  readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
const sqlOf = (name: string) => readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS), 'utf8');

/**
 * Upgrading a database that already has schools. A scratch database is taken to the migration before
 * procurement, given schools with roles, and the migration is applied.
 */
describe('Upgrading existing schools to procurement', () => {
  const admin = new URL(inject('adminDatabaseUrl'));
  const migratorLogin = new URL(inject('migratorDatabaseUrl'));
  const name = `smsys_test_procurement_${randomBytes(5).toString('hex')}`;
  const urlOf = (login: URL) => {
    const url = new URL(admin);
    url.username = login.username;
    url.password = login.password;
    url.pathname = `/${name}`;
    return url.href;
  };
  const target = names().find((n) => n.endsWith('_procurement'))!;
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

  it('grants the procurement permissions to the standard roles that exist, and leaves other roles alone', async () => {
    const school = (await db.query<{ id: string }>(`INSERT INTO schools (id, name, updated_at) VALUES (gen_random_uuid(), 'One', now()) RETURNING id`)).rows[0].id;
    const keys = ['school_admin', 'bursar', 'teacher', 'registrar', 'something_else'];
    for (const key of keys) {
      await db.query(`INSERT INTO school_roles (id, school_id, key, name, updated_at) VALUES (gen_random_uuid(), $1, $2, $2, now())`, [school, key]);
    }

    await db.query(sqlOf(target));

    const granted = async (key: string) =>
      (await db.query<{ permission: string }>(
        `SELECT p.permission FROM school_role_permissions p JOIN school_roles r ON r.id = p.school_role_id WHERE r.school_id = $1 AND r.key = $2`, [school, key],
      )).rows.map((r) => r.permission).sort();
    const inCode = (permissions: readonly string[]) => permissions.filter((p) => p.startsWith('school.procurement.')).sort();

    expect(await granted('school_admin')).toEqual(inCode(Object.values(ProcurementPermissions)));
    for (const key of ['bursar', 'teacher', 'registrar'] as const) {
      expect(await granted(key)).toEqual(inCode(STANDARD_ROLES[key].permissions));
    }
    expect(await granted('something_else')).toEqual([]);
    // The new roles are created when first given to someone, not for every school.
    expect((await db.query(`SELECT count(*)::int AS n FROM school_roles`)).rows[0].n).toBe(keys.length);
  });
});
