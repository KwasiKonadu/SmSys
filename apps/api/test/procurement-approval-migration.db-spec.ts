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

/**
 * Upgrading a database that already has procurement records made under named approvers: a request part way
 * through its levels carries on, and permission alone now decides who may act on it.
 */
describe('Upgrading procurement to approval by permission', () => {
  const admin = new URL(inject('adminDatabaseUrl'));
  const migratorLogin = new URL(inject('migratorDatabaseUrl'));
  const name = `smsys_test_approval_${randomBytes(5).toString('hex')}`;
  const urlOf = (login: URL) => {
    const url = new URL(admin);
    url.username = login.username;
    url.password = login.password;
    url.pathname = `/${name}`;
    return url.href;
  };
  const target = names().find((n) => n.endsWith('_procurement_permission_approval'))!;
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

  it('keeps pending requests, their decisions and workflow, and drops the named approvers', async () => {
    const insert = async (table: string, row: Record<string, unknown>) => {
      const columns = Object.keys(row);
      await db.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    };
    const now = new Date();
    const school = randomUUID();
    await insert('schools', { id: school, name: 'One', updated_at: now });
    const member = async (permissions: string[]) => {
      const [user, membership, role] = [randomUUID(), randomUUID(), randomUUID()];
      await insert('users', { id: user, school_id: school, email: `${user}@example.test`, full_name: 'A Person', password_hash: 'x', email_verified_at: now, updated_at: now });
      await insert('school_memberships', { id: membership, user_id: user, school_id: school, updated_at: now });
      await insert('school_roles', { id: role, school_id: school, key: role, name: 'Role', updated_at: now });
      await insert('school_role_assignments', { id: randomUUID(), school_id: school, membership_id: membership, school_role_id: role });
      for (const permission of permissions) await insert('school_role_permissions', { school_id: school, school_role_id: role, permission });
      return { user, membership };
    };
    const requester = await member([]);
    const named = await member(['school.procurement.requests.approve']);
    const unnamed = await member(['school.procurement.requests.approve']);
    const [staff, version, request] = [randomUUID(), randomUUID(), randomUUID()];
    await insert('staff', { id: staff, school_id: school, first_name: 'Ama', last_name: 'Mensah', user_id: requester.user, updated_at: now });
    await insert('procurement_workflow_versions', { id: version, school_id: school, version: 1 });
    for (const position of [1, 2]) {
      const level = randomUUID();
      await insert('procurement_workflow_levels', { id: level, school_id: school, version_id: version, position, name: `Level ${position}` });
      await insert('procurement_level_approvers', { id: randomUUID(), school_id: school, level_id: level, membership_id: named.membership });
    }
    await db.query('UPDATE procurement_workflow_versions SET is_active = true, activated_at = now() WHERE id = $1', [version]);
    await insert('procurement_requests', { id: request, school_id: school, requester_staff_id: staff, requester_user_id: requester.user, reason: 'Supplies', currency: 'GHS', updated_at: now });
    await insert('procurement_request_lines', { id: randomUUID(), school_id: school, request_id: request, position: 1, description: 'Chalk', unit: 'box', quantity: 1, updated_at: now });
    await db.query(`UPDATE procurement_requests SET status = 'SUBMITTED', workflow_version_id = $2, current_level = 1, submitted_at = now() WHERE id = $1`, [request, version]);
    const decide = (level: number, user: string) =>
      insert('procurement_decisions', { id: randomUUID(), school_id: school, request_id: request, level, decision: 'APPROVED', decided_by_user_id: user });
    await decide(1, named.user);
    await db.query('UPDATE procurement_requests SET current_level = 2 WHERE id = $1', [request]);
    await expect(decide(2, unnamed.user)).rejects.toThrow(/may not decide/);

    await db.query(sqlOf(target));

    expect((await db.query(`SELECT to_regclass('public.procurement_level_approvers') AS t`)).rows[0].t).toBeNull();
    expect((await db.query('SELECT status, current_level, workflow_version_id FROM procurement_requests')).rows).toEqual([{ status: 'SUBMITTED', current_level: 2, workflow_version_id: version }]);
    await expect(decide(2, requester.user)).rejects.toThrow(/own request/);
    await decide(2, unnamed.user);
    await db.query(`UPDATE procurement_requests SET status = 'APPROVED', decided_at = now() WHERE id = $1`, [request]);
    expect((await db.query('SELECT count(*)::int AS n FROM procurement_decisions')).rows[0].n).toBe(2);
  });
});
