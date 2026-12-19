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
describe('Upgrading existing schools to school configuration', () => {
  const admin = new URL(inject('adminDatabaseUrl'));
  const migratorLogin = new URL(inject('migratorDatabaseUrl'));
  const name = `smsys_test_cfg_${randomBytes(5).toString('hex')}`;
  const urlOf = (login: URL) => {
    const url = new URL(admin);
    url.username = login.username;
    url.password = login.password;
    url.pathname = `/${name}`;
    return url.href;
  };
  const target = names().find((n) => n.endsWith('_school_configuration'))!;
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

  it('gives every school settings, seeded from its registration where it has one, and the new permissions to its administrator role', async () => {
    const user = (await db.query<{ id: string }>(
      `INSERT INTO users (id, full_name, email, password_hash, updated_at) VALUES (gen_random_uuid(), 'U', 'u@example.test', 'x', now()) RETURNING id`,
    )).rows[0].id;
    const school = async (label: string) =>
      (await db.query<{ id: string }>(`INSERT INTO schools (id, name, updated_at) VALUES (gen_random_uuid(), $1, now()) RETURNING id`, [label])).rows[0].id;
    const approved = await school('Approved from a registration');
    const bare = await school('Created without a registration');

    await db.query(
      `INSERT INTO school_registrations (id, status, created_by_user_id, country_code, region, town, address_line, school_email, school_phone, school_id, updated_at)
       VALUES (gen_random_uuid(), 'APPROVED', $1, 'KE', 'Nairobi', 'Nairobi', '1 Moi Avenue', 'office@school.test', '+254 700 000000', $2, now())`,
      [user, approved],
    );
    const role = async (schoolId: string, key: string) => {
      const id = (await db.query<{ id: string }>(
        `INSERT INTO school_roles (id, school_id, key, name, updated_at) VALUES (gen_random_uuid(), $1, $2, $2, now()) RETURNING id`, [schoolId, key],
      )).rows[0].id;
      await db.query(`INSERT INTO school_role_permissions (school_id, school_role_id, permission) VALUES ($1, $2, 'school.profile.read')`, [schoolId, id]);
      return id;
    };
    await role(approved, 'school_admin');
    await role(approved, 'bursar');
    await role(bare, 'school_admin');

    await db.query(sqlOf(target));

    const profiles = (await db.query(`SELECT * FROM school_profiles`)).rows;
    expect(profiles).toHaveLength(2);
    const of = (id: string) => profiles.find((p) => p.school_id === id);
    expect(of(approved)).toMatchObject({ country_code: 'KE', region: 'Nairobi', official_phone: '+254 700 000000', official_email: 'office@school.test', address_line: '1 Moi Avenue' });
    expect(of(bare)).toMatchObject({ country_code: 'GH', region: null, time_zone: 'Africa/Accra', currency_code: 'GHS' });
    expect(of(approved).confirmed_at).toBeNull(); // an administrator still has to confirm

    const granted = async (schoolId: string, key: string) =>
      (await db.query<{ permission: string }>(
        `SELECT p.permission FROM school_role_permissions p JOIN school_roles r ON r.id = p.school_role_id
         WHERE r.school_id = $1 AND r.key = $2`, [schoolId, key],
      )).rows.map((r) => r.permission).sort((a, b) => a.localeCompare(b));
    expect(await granted(approved, 'school_admin')).toEqual(
      [
        'school.academic.read', 'school.calendar.manage', 'school.history.read', 'school.profile.read', 'school.setup.complete',
        'school.settings.manage', 'school.settings.read', 'school.structure.manage', 'school.subjects.manage',
      ].sort((a, b) => a.localeCompare(b)),
    );
    expect(await granted(bare, 'school_admin')).toHaveLength(9);
    expect(await granted(approved, 'bursar')).toEqual(['school.profile.read']); // other roles are left as they were
  });
});
