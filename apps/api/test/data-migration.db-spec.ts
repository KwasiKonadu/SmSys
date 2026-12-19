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
describe('Upgrading existing schools to data import and export', () => {
  const admin = new URL(inject('adminDatabaseUrl'));
  const migratorLogin = new URL(inject('migratorDatabaseUrl'));
  const name = `smsys_test_data_${randomBytes(5).toString('hex')}`;
  const urlOf = (login: URL) => {
    const url = new URL(admin);
    url.username = login.username;
    url.password = login.password;
    url.pathname = `/${name}`;
    return url.href;
  };
  const target = names().find((n) => n.endsWith('_data_import_export'))!;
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

  it('grants the data permissions to existing administrator roles only, and protects the history', async () => {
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
         WHERE r.school_id = $1 AND r.key = $2 AND p.permission <> 'school.profile.read'`, [schoolId, key],
      )).rows.map((r) => r.permission).sort((a, b) => a.localeCompare(b));
    const expected = [
      'school.imports.read', 'school.imports.manage', 'school.imports.review', 'school.imports.approve', 'school.imports.templates.manage',
      'school.exports.manage', 'school.exports.full', 'school.exports.download',
    ].sort((a, b) => a.localeCompare(b));
    expect(await granted(one, 'school_admin')).toEqual(expected);
    expect(await granted(two, 'school_admin')).toEqual(expected);
    expect(await granted(one, 'bursar')).toEqual([]);

    const may = async (table: string, privilege: string) =>
      (await db.query<{ ok: boolean }>(`SELECT has_table_privilege('smsys_runtime', $1, $2) AS ok`, [table, privilege])).rows[0].ok;
    for (const table of ['import_jobs', 'import_rows', 'export_jobs', 'import_events']) expect(await may(table, 'DELETE'), table).toBe(false);
    expect(await may('import_events', 'UPDATE')).toBe(false);
  });
});
