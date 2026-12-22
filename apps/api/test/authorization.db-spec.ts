import request from 'supertest';
import { Controller, Get } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { AccessPermissions } from '../src/access/permissions/index.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  connectMigrator,
  createTestApp,
  Fixtures,
  get,
  login,
  type Session,
  truncateAll,
  ORIGIN,
} from './support/test-app.js';

const { PLATFORM_ROLES_READ, SCHOOL_ROLES_READ, SCHOOL_MEMBERS_READ } = AccessPermissions;

/** A route that forgot to declare what it requires. */
@Controller('undeclared')
class UndeclaredController {
  @Get()
  index() {
    return { leaked: true };
  }
}

describe('Authorization and tenant isolation', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await createTestApp({}, [UndeclaredController]);
    prisma = app.get(PrismaService);
    fixtures = new Fixtures(prisma);
    migrator = await connectMigrator();
  });
  beforeEach(() => truncateAll(migrator));
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  /** Two schools, each with data, and one user per situation. */
  async function setup() {
    const [schoolA, schoolB] = [await fixtures.school('School A'), await fixtures.school('School B')];
    const users = {
      // Administrator of A only.
      alice: await fixtures.user({ email: 'alice@example.test', fullName: 'Alice' }),
      // Member of A who can list members, but not roles.
      bob: await fixtures.user({ email: 'bob@example.test', fullName: 'Bob' }),
      // Administrator of A; only reads members in B.
      carol: await fixtures.user({ email: 'carol@example.test', fullName: 'Carol' }),
      // Belongs to no school.
      dave: await fixtures.user({ email: 'dave@example.test', fullName: 'Dave' }),
      // Suspended member of A with an administrator's role.
      erin: await fixtures.user({ email: 'erin@example.test', fullName: 'Erin' }),
      // Platform administrator, with no school membership.
      pat: await fixtures.user({ email: 'pat@example.test', fullName: 'Pat' }),
      // Has a platform role that grants nothing.
      quinn: await fixtures.user({ email: 'quinn@example.test', fullName: 'Quinn' }),
    };

    const admin = [SCHOOL_ROLES_READ, SCHOOL_MEMBERS_READ];
    await fixtures.schoolMember(users.alice.id, schoolA.id, admin);
    await fixtures.schoolMember(users.bob.id, schoolA.id, [SCHOOL_MEMBERS_READ]);
    await fixtures.schoolMember(users.carol.id, schoolA.id, admin);
    const erin = await fixtures.schoolMember(users.erin.id, schoolA.id, admin);
    await prisma.schoolMembership.update({ where: { id: erin.id }, data: { status: 'SUSPENDED' } });
    await fixtures.platformRole(users.pat.id, [PLATFORM_ROLES_READ], 'platform_admin');
    await fixtures.platformRole(users.quinn.id, [], 'platform_observer');

    // A second school's member, to prove data does not leak across.
    const frank = await fixtures.user({ email: 'frank@example.test', fullName: 'Frank' });
    await fixtures.schoolMember(frank.id, schoolB.id, admin);

    const sessions: Record<keyof typeof users, Session> = {} as never;
    for (const [name, user] of Object.entries(users)) {
      sessions[name as keyof typeof users] = await login(app, user.email);
    }
    return { schoolA, schoolB, users, sessions };
  }

  describe('default deny', () => {
    it('denies a route that declares no requirement, even to a signed-in user', async () => {
      const { sessions } = await setup();

      await get(app, '/undeclared').expect(403);
      await get(app, '/undeclared', sessions.pat).expect(403);
    });

    it('requires sign-in for every protected route', async () => {
      const { schoolA } = await setup();

      await get(app, '/platform/roles').expect(401);
      await get(app, `/schools/${schoolA.id}/roles`).expect(401);
      await get(app, `/schools/${schoolA.id}/members`).expect(401);
    });

    it('keeps health checks public', async () => {
      await get(app, '/health').expect(200);
      await get(app, '/health/ready').expect(200);
    });
  });

  describe('school permissions', () => {
    it('lets a member with the permission read their school', async () => {
      const { schoolA, sessions } = await setup();

      const members = await get(app, `/schools/${schoolA.id}/members`, sessions.alice).expect(200);
      const roles = await get(app, `/schools/${schoolA.id}/roles`, sessions.alice).expect(200);

      expect(members.body.map((m: { user: { fullName: string } }) => m.user.fullName).sort()).toEqual([
        'Alice',
        'Bob',
        'Carol',
        'Erin',
      ]);
      expect(roles.body).toHaveLength(4);
      expect(JSON.stringify([members.body, roles.body])).not.toMatch(/password|argon2/i);
    });

    it('refuses a member who lacks the permission', async () => {
      const { schoolA, sessions } = await setup();

      await get(app, `/schools/${schoolA.id}/members`, sessions.bob).expect(200);
      await get(app, `/schools/${schoolA.id}/roles`, sessions.bob).expect(403);
    });

    it('refuses a user with no membership, as if the school did not exist', async () => {
      const { schoolA, sessions } = await setup();
      const missing = await get(app, '/schools/019a0000-0000-7000-8000-000000000000/members', sessions.dave).expect(404);

      const response = await get(app, `/schools/${schoolA.id}/members`, sessions.dave).expect(404);

      expect(response.body).toEqual(missing.body);
    });

    it('refuses a suspended membership, whatever its roles', async () => {
      const { schoolA, sessions } = await setup();

      await get(app, `/schools/${schoolA.id}/members`, sessions.erin).expect(404);
      await get(app, `/schools/${schoolA.id}/roles`, sessions.erin).expect(404);
    });

    it('refuses an ended membership', async () => {
      const { schoolA, users, sessions } = await setup();
      await prisma.schoolMembership.updateMany({
        where: { userId: users.alice.id, schoolId: schoolA.id },
        data: { status: 'ENDED' },
      });

      await get(app, `/schools/${schoolA.id}/members`, sessions.alice).expect(404);
    });

    it.each(['not-a-uuid', '123', 'null', '%00'])('refuses the school id %j', async (id) => {
      const { sessions } = await setup();

      await get(app, `/schools/${id}/members`, sessions.alice).expect(404);
    });
  });

  describe('tenant isolation', () => {
    it("never shows one school's data in another's response", async () => {
      const { schoolA, schoolB, sessions } = await setup();

      const inA = await get(app, `/schools/${schoolA.id}/members`, sessions.carol).expect(200);
      const inB = await get(app, `/schools/${schoolB.id}/members`, await login(app, 'frank@example.test')).expect(200);

      const names = (body: { user: { fullName: string } }[]) => body.map((m) => m.user.fullName).sort();
      expect(names(inA.body)).toEqual(['Alice', 'Bob', 'Carol', 'Erin']);
      expect(names(inB.body)).toEqual(['Frank']);
    });

    it("refuses another school's resources to a user who only belongs elsewhere", async () => {
      const { schoolA, schoolB, sessions } = await setup();

      await get(app, `/schools/${schoolB.id}/members`, sessions.alice).expect(404);
      await get(app, `/schools/${schoolB.id}/roles`, sessions.alice).expect(404);
      await get(app, `/schools/${schoolA.id}/members`, sessions.alice).expect(200);
    });

    it('keeps one account to one school: the database refuses a second membership', async () => {
      const { schoolA, schoolB, users, sessions } = await setup();

      await expect(fixtures.membership(users.carol.id, schoolB.id)).rejects.toThrow();
      await get(app, `/schools/${schoolA.id}/roles`, sessions.carol).expect(200);
      await get(app, `/schools/${schoolB.id}/members`, sessions.carol).expect(404);
    });

    it('treats the same address at two schools as two unrelated accounts', async () => {
      const { schoolA, schoolB } = await setup();
      const address = 'same@example.test';
      const signIn = (school: string | undefined, password: string) =>
        request(app.getHttpServer()).post('/auth/login').set('Origin', ORIGIN).send({ email: address, password, school });
      const inA = await fixtures.user({ email: address, password: 'First-School-Password-1!', schoolId: schoolA.id });
      const inB = await fixtures.user({ email: address, password: 'Second-School-Password-2!', schoolId: schoolB.id });
      await fixtures.schoolMember(inA.id, schoolA.id, [SCHOOL_MEMBERS_READ]);
      await fixtures.schoolMember(inB.id, schoolB.id, [SCHOOL_MEMBERS_READ]);

      const first = await signIn(schoolA.slug, 'First-School-Password-1!').expect(200);
      expect(first.body.user.id).toBe(inA.id);
      expect((await signIn(schoolB.slug, 'Second-School-Password-2!').expect(200)).body.user.id).toBe(inB.id);
      // Neither password opens the other school, and neither account exists at the platform's own sign-in.
      await signIn(schoolB.slug, 'First-School-Password-1!').expect(401);
      await signIn(schoolA.slug, 'Second-School-Password-2!').expect(401);
      await signIn(undefined, 'First-School-Password-1!').expect(401);
      await signIn('no-such-school', 'First-School-Password-1!').expect(401);
    });

    it('ignores a school id supplied anywhere other than the path', async () => {
      const { schoolA, schoolB, sessions } = await setup();

      const response = await get(app, `/schools/${schoolA.id}/members?schoolId=${schoolB.id}`, sessions.alice)
        .set('X-School-Id', schoolB.id)
        .set('Cookie', `${sessions.alice.header}; schoolId=${schoolB.id}`)
        .expect(200);

      expect(response.body.map((m: { user: { fullName: string } }) => m.user.fullName)).not.toContain('Frank');
    });

    it('lists only the signed-in user’s own active schools', async () => {
      const { schoolA, sessions } = await setup();

      const carol = (await get(app, '/auth/me/access', sessions.carol).expect(200)).body;
      const alice = (await get(app, '/auth/me/access', sessions.alice).expect(200)).body;
      const erin = (await get(app, '/auth/me/access', sessions.erin).expect(200)).body;
      const dave = (await get(app, '/auth/me/access', sessions.dave).expect(200)).body;

      expect(carol.schools.map((s: { school: { id: string } }) => s.school.id)).toEqual([schoolA.id]);
      expect(alice.schools).toHaveLength(1);
      expect(erin.schools).toEqual([]);
      expect(dave.schools).toEqual([]);
      expect(dave.platform).toEqual({ roles: [], permissions: [] });
    });

    it('is enforced by the database: a role cannot be given to another school’s member', async () => {
      const { schoolA, schoolB, users } = await setup();
      const membershipInA = await prisma.schoolMembership.findFirstOrThrow({
        where: { userId: users.alice.id, schoolId: schoolA.id },
      });
      const roleInB = await fixtures.schoolRole(schoolB.id, [SCHOOL_MEMBERS_READ]);

      await expect(
        prisma.schoolRoleAssignment.create({
          data: { schoolId: schoolA.id, membershipId: membershipInA.id, schoolRoleId: roleInB.id },
        }),
      ).rejects.toThrow(/foreign key/i);
      await expect(
        prisma.schoolRoleAssignment.create({
          data: { schoolId: schoolB.id, membershipId: membershipInA.id, schoolRoleId: roleInB.id },
        }),
      ).rejects.toThrow(/foreign key/i);
    });
  });

  describe('platform permissions', () => {
    it('lets a platform administrator read platform roles', async () => {
      const { sessions } = await setup();

      const response = await get(app, '/platform/roles', sessions.pat).expect(200);

      expect(response.body.map((r: { key: string }) => r.key).sort()).toEqual(['platform_admin', 'platform_observer']);
    });

    it('refuses a platform role that lacks the permission, and users with no platform role', async () => {
      const { sessions } = await setup();

      await get(app, '/platform/roles', sessions.quinn).expect(403);
      await get(app, '/platform/roles', sessions.dave).expect(403);
    });
  });

  describe('separation of platform and school access', () => {
    it('does not make a school administrator a platform administrator', async () => {
      const { sessions } = await setup();

      await get(app, '/platform/roles', sessions.alice).expect(403);
      await get(app, '/platform/roles', sessions.carol).expect(403);
    });

    it('does not give a platform administrator access to any school', async () => {
      const { schoolA, schoolB, sessions } = await setup();

      await get(app, `/schools/${schoolA.id}/members`, sessions.pat).expect(404);
      await get(app, `/schools/${schoolB.id}/roles`, sessions.pat).expect(404);
    });

    it('ignores a school permission placed on a platform role', async () => {
      const { schoolA, users, sessions } = await setup();
      await prisma.platformRolePermission.create({
        data: {
          platformRoleId: (await prisma.platformRole.findUniqueOrThrow({ where: { key: 'platform_observer' } })).id,
          permission: SCHOOL_MEMBERS_READ,
        },
      });
      expect(users.quinn).toBeDefined();

      await get(app, `/schools/${schoolA.id}/members`, sessions.quinn).expect(404);
      const { body } = await get(app, '/auth/me/access', sessions.quinn).expect(200);
      expect(body.platform.permissions).toEqual([]);
    });

    it('ignores a platform permission placed on a school role, and an unknown key', async () => {
      const { schoolA, users, sessions } = await setup();
      const role = await fixtures.schoolRole(schoolA.id, [PLATFORM_ROLES_READ, 'school.nothing.here']);
      const membership = await prisma.schoolMembership.findFirstOrThrow({
        where: { userId: users.bob.id, schoolId: schoolA.id },
      });
      await prisma.schoolRoleAssignment.create({
        data: { schoolId: schoolA.id, membershipId: membership.id, schoolRoleId: role.id },
      });

      await get(app, '/platform/roles', sessions.bob).expect(403);
      const { body } = await get(app, '/auth/me/access', sessions.bob).expect(200);
      expect(body.schools[0].permissions).toEqual([SCHOOL_MEMBERS_READ]);
      expect(body.platform.permissions).toEqual([]);
    });

    it('reports platform and school access separately for the current user', async () => {
      const { schoolA, sessions } = await setup();

      const { body } = await get(app, '/auth/me/access', sessions.pat).expect(200);

      expect(body.platform).toEqual({
        roles: [{ key: 'platform_admin', name: 'platform_admin' }],
        permissions: [PLATFORM_ROLES_READ],
      });
      expect(body.schools).toEqual([]);
      expect(schoolA.id).toBeDefined();
    });
  });
});
