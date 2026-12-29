import { randomBytes, randomUUID } from 'node:crypto';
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

/** Removing the priority "LOW" from a database that already holds requests. */
describe('Upgrading procurement priorities', () => {
  const admin = new URL(inject('adminDatabaseUrl'));
  const migratorLogin = new URL(inject('migratorDatabaseUrl'));
  const name = `smsys_test_priority_${randomBytes(5).toString('hex')}`;
  const urlOf = (login: URL) => {
    const url = new URL(admin);
    url.username = login.username;
    url.password = login.password;
    url.pathname = `/${name}`;
    return url.href;
  };
  const target = names().find((n) => n.endsWith('_procurement_priority'))!;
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

  it('stops rather than rewrite a LOW request, and otherwise keeps every request as it was', async () => {
    const insert = async (table: string, row: Record<string, unknown>) => {
      const columns = Object.keys(row);
      await db.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    };
    const now = new Date();
    const [school, user, membership, staff] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await insert('schools', { id: school, name: 'One', updated_at: now });
    await insert('users', { id: user, school_id: school, email: 'a@example.test', full_name: 'A Person', password_hash: 'x', updated_at: now });
    await insert('school_memberships', { id: membership, user_id: user, school_id: school, updated_at: now });
    await insert('staff', { id: staff, school_id: school, first_name: 'Ama', last_name: 'Mensah', user_id: user, updated_at: now });
    const request = async (priority: string) => {
      const id = randomUUID();
      await insert('procurement_requests', { id, school_id: school, requester_staff_id: staff, requester_user_id: user, reason: 'Supplies', currency: 'GHS', priority, updated_at: now });
      return id;
    };
    await request('URGENT');
    const low = await request('LOW');
    const rows = async () => (await db.query('SELECT number, priority, status, updated_at FROM procurement_requests ORDER BY number')).rows;
    const before = await rows();

    // Prisma runs a migration as one batch, so a refusal leaves nothing half done.
    await expect(db.query(sqlOf(target))).rejects.toThrow(/priority LOW exist/);
    expect(await rows()).toEqual(before);

    await db.query(`UPDATE procurement_requests SET priority = 'NORMAL' WHERE id = $1`, [low]);
    const resolved = await rows();
    await db.query(sqlOf(target));
    expect(await rows()).toEqual(resolved);
    await expect(request('LOW')).rejects.toThrow(/invalid input value for enum/);
    await request('HIGH');
  });
});
