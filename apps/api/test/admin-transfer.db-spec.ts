import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountMail } from '../src/auth/account-mail.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { captureMail } from './support/mail.js';
import { ALL_PLATFORM_PERMISSIONS, as, type Client } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, truncateAll } from './support/test-app.js';

describe('primary administrator transfer', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let fixtures: Fixtures;
  const mail = captureMail();

  beforeAll(async () => {
    app = await createTestApp({}, [], mail.install);
    prisma = app.get(PrismaService);
    migrator = await connectMigrator();
  });
  beforeEach(async () => {
    await app.get(AccountMail).settled();
    await truncateAll(migrator);
    mail.sent.length = 0;
    fixtures = new Fixtures(prisma);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  const ADMIN = ['school.members.read', 'school.members.manage'];

  async function world() {
    const school = await fixtures.school('Transfer School');
    const role = await fixtures.schoolRole(school.id, ADMIN, 'school_admin');
    const person = async (email: string, options: { verified?: boolean; admin?: boolean; schoolId?: string } = {}) => {
      const user = await fixtures.user({ email, fullName: email.split('@')[0], verified: options.verified });
      const membership = await fixtures.membership(user.id, options.schoolId ?? school.id);
      if (options.admin) await prisma.schoolRoleAssignment.create({ data: { schoolId: school.id, membershipId: membership.id, schoolRoleId: role.id } });
      return { user, membership, client: as(app, await login(app, email)) };
    };
    const head = await person('head@school.test', { admin: true });
    const deputy = await person('deputy@school.test');
    const other = await person('other@school.test', { admin: true });
    await prisma.school.update({ where: { id: school.id }, data: { primaryAdministratorUserId: head.user.id, status: 'OPERATIONAL' } });
    const platformUser = await fixtures.user({ email: 'admin@platform.test' });
    await fixtures.platformRole(platformUser.id, ALL_PLATFORM_PERMISSIONS);
    const platform = as(app, await login(app, platformUser.email));
    return { school, head, deputy, other, platform, person, path: `/schools/${school.id}/admin-transfer`, platformPath: `/platform/schools/${school.id}/admin-transfer` };
  }

  const offer = (client: Client, path: string, membershipId: string, keepAdministratorRole = true) => client.post(path).send({ membershipId, keepAdministratorRole });
  const primary = async (schoolId: string) => (await prisma.school.findUniqueOrThrow({ where: { id: schoolId } })).primaryAdministratorUserId;
  const rolesOf = async (membershipId: string) => (await prisma.schoolRoleAssignment.findMany({ where: { membershipId }, include: { schoolRole: true } })).map((r) => r.schoolRole.key);
  const events = async () => (await prisma.auditEvent.findMany({ where: { type: { in: ['ADMIN_TRANSFER_INITIATED', 'ADMIN_TRANSFER_ACCEPTED', 'ADMIN_TRANSFER_DECLINED', 'ADMIN_TRANSFER_CANCELLED', 'ADMIN_TRANSFER_EXPIRED'] } }, orderBy: { occurredAt: 'asc' } }));
  const expire = () => migrator.query(`UPDATE primary_admin_transfers SET expires_at = now() - interval '1 second'`);

  it('changes nothing until the recipient accepts, then moves the designation and records both people', async () => {
    const w = await world();
    await offer(w.head.client, w.path, w.deputy.membership.id).expect(201);
    expect(await primary(w.school.id)).toBe(w.head.user.id);
    await app.get(AccountMail).settled();
    expect(mail.to('deputy@school.test')).toHaveLength(1);

    const mine = await w.deputy.client.get('/admin-transfers').expect(200);
    expect(mine.body.items).toMatchObject([{ schoolName: 'Transfer School' }]);
    const id: string = mine.body.items[0].id;
    // Nobody else can see or take it.
    expect((await w.other.client.get('/admin-transfers').expect(200)).body.items).toEqual([]);
    await w.other.client.post(`/admin-transfers/${id}/accept`).expect(404);
    await w.head.client.post(`/admin-transfers/${id}/accept`).expect(404);

    await w.deputy.client.post(`/admin-transfers/${id}/accept`).expect(200);
    expect(await primary(w.school.id)).toBe(w.deputy.user.id);
    expect(await rolesOf(w.deputy.membership.id)).toEqual(['school_admin']);
    expect(await rolesOf(w.head.membership.id)).toEqual(['school_admin']);
    await w.deputy.client.post(`/admin-transfers/${id}/accept`).expect(404);

    const trail = await events();
    expect(trail.map((e) => e.type)).toEqual(['ADMIN_TRANSFER_INITIATED', 'ADMIN_TRANSFER_ACCEPTED']);
    expect(trail[1]).toMatchObject({ actorUserId: w.deputy.user.id, schoolId: w.school.id, metadata: { previousAdministratorUserId: w.head.user.id, newAdministratorUserId: w.deputy.user.id } });
  });

  it('removes only the administrator role from the previous primary when that is chosen', async () => {
    const w = await world();
    const teacher = await fixtures.schoolRole(w.school.id, [], 'teacher');
    await prisma.schoolRoleAssignment.create({ data: { schoolId: w.school.id, membershipId: w.head.membership.id, schoolRoleId: teacher.id } });
    const made = await offer(w.head.client, w.path, w.deputy.membership.id, false).expect(201);
    await w.deputy.client.post(`/admin-transfers/${made.body.id}/accept`).expect(200);
    expect(await rolesOf(w.head.membership.id)).toEqual(['teacher']);
    expect((await prisma.schoolMembership.findUniqueOrThrow({ where: { id: w.head.membership.id } })).status).toBe('ACTIVE');
    await w.head.client.get(w.path).expect(403);
  });

  it('can be started only by the primary administrator, or by the platform', async () => {
    const w = await world();
    const another = await offer(w.other.client, w.path, w.deputy.membership.id).expect(403);
    expect(another.body.code).toBe('NOT_PRIMARY_ADMINISTRATOR');
    await offer(w.deputy.client, w.path, w.other.membership.id).expect(403);
    await offer(w.head.client, w.platformPath, w.deputy.membership.id).expect(403);
    const self = await offer(w.head.client, w.path, w.head.membership.id).expect(409);
    expect(self.body.code).toBe('SELF_TRANSFER');
    await offer(w.platform, w.platformPath, w.deputy.membership.id).expect(201);
    expect((await events())[0].metadata).toMatchObject({ byPlatform: true });
  });

  it('refuses recipients who are inactive, unverified or from another school', async () => {
    const w = await world();
    const unverified = await w.person('new@school.test', { verified: false });
    const elsewhere = await fixtures.school('Elsewhere');
    const stranger = await w.person('stranger@else.test', { schoolId: elsewhere.id });
    expect((await offer(w.head.client, w.path, unverified.membership.id).expect(409)).body.code).toBe('EMAIL_NOT_VERIFIED');
    await offer(w.head.client, w.path, stranger.membership.id).expect(404);
    await prisma.schoolMembership.update({ where: { id: w.deputy.membership.id }, data: { status: 'SUSPENDED' } });
    expect((await offer(w.head.client, w.path, w.deputy.membership.id).expect(409)).body.code).toBe('MEMBER_NOT_ACTIVE');
    expect(await prisma.primaryAdminTransfer.count()).toBe(0);
  });

  it('checks the recipient again when they accept', async () => {
    const w = await world();
    const made = await offer(w.head.client, w.path, w.deputy.membership.id).expect(201);
    await prisma.schoolMembership.update({ where: { id: w.deputy.membership.id }, data: { status: 'ENDED' } });
    await w.deputy.client.post(`/admin-transfers/${made.body.id}/accept`).expect(409);
    await prisma.schoolMembership.update({ where: { id: w.deputy.membership.id }, data: { status: 'ACTIVE' } });
    await prisma.user.update({ where: { id: w.deputy.user.id }, data: { emailVerifiedAt: null } });
    await w.deputy.client.post(`/admin-transfers/${made.body.id}/accept`).expect(409);
    await prisma.user.update({ where: { id: w.deputy.user.id }, data: { emailVerifiedAt: new Date() } });
    await prisma.school.update({ where: { id: w.school.id }, data: { status: 'SUSPENDED' } });
    await w.deputy.client.post(`/admin-transfers/${made.body.id}/accept`).expect(403);
    expect(await primary(w.school.id)).toBe(w.head.user.id);
  });

  it('cannot be accepted once cancelled, declined or expired, and each is recorded', async () => {
    const w = await world();
    const accept = (id: string) => w.deputy.client.post(`/admin-transfers/${id}/accept`);

    const first = await offer(w.head.client, w.path, w.deputy.membership.id).expect(201);
    await w.other.client.delete(w.path).expect(403);
    await w.head.client.delete(w.path).expect(204);
    await accept(first.body.id).expect(404);

    const second = await offer(w.head.client, w.path, w.deputy.membership.id).expect(201);
    await w.deputy.client.post(`/admin-transfers/${second.body.id}/decline`).expect(204);
    await accept(second.body.id).expect(404);

    const third = await offer(w.head.client, w.path, w.deputy.membership.id).expect(201);
    await expire();
    await accept(third.body.id).expect(404);
    await accept(third.body.id).expect(404);

    expect((await events()).map((e) => e.type.replace('ADMIN_TRANSFER_', ''))).toEqual(['INITIATED', 'CANCELLED', 'INITIATED', 'DECLINED', 'INITIATED', 'EXPIRED']);
    expect(await primary(w.school.id)).toBe(w.head.user.id);
    // An expired offer does not block a new one.
    await offer(w.head.client, w.path, w.deputy.membership.id).expect(201);
  });

  it('keeps exactly one pending offer and one primary administrator under concurrency', async () => {
    const w = await world();
    const offers = await Promise.all([
      offer(w.head.client, w.path, w.deputy.membership.id),
      offer(w.head.client, w.path, w.other.membership.id),
      offer(w.platform, w.platformPath, w.deputy.membership.id),
    ]);
    expect(offers.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 409, 409]);
    const [pending] = await prisma.primaryAdminTransfer.findMany({ where: { status: 'PENDING' } });
    const recipient = pending.toUserId === w.deputy.user.id ? w.deputy : w.other;

    // Accepting twice while the offer is being cancelled: one outcome, consistently applied.
    const results = await Promise.all([
      recipient.client.post(`/admin-transfers/${pending.id}/accept`),
      recipient.client.post(`/admin-transfers/${pending.id}/accept`),
      w.platform.delete(w.platformPath),
    ]);
    const after = await prisma.primaryAdminTransfer.findUniqueOrThrow({ where: { id: pending.id } });
    expect(results.filter((r) => r.status < 300)).toHaveLength(1);
    expect(await primary(w.school.id)).toBe(after.status === 'ACCEPTED' ? recipient.user.id : w.head.user.id);
    expect((await events()).filter((e) => e.type !== 'ADMIN_TRANSFER_INITIATED')).toHaveLength(1);
  });

  it('gives the platform a way to add an administrator when no member can take over', async () => {
    const w = await world();
    const path = `/platform/schools/${w.school.id}/recovery-administrator`;
    await w.head.client.post(path).send({ fullName: 'Intruder', email: 'intruder@school.test' }).expect(403);
    await w.platform.post(path).send({ fullName: 'Deputy', email: 'deputy@school.test' }).expect(409);
    const made = await w.platform.post(path).send({ fullName: 'New Head', email: 'newhead@school.test' }).expect(201);
    await as(app).post('/invitations/activate').send({ token: made.body.invitationToken, password: 'correct horse battery' }).expect(201);
    // Joining as an administrator does not make them primary.
    expect(await primary(w.school.id)).toBe(w.head.user.id);
  });

  it('keeps the history: the application cannot delete a transfer', async () => {
    const w = await world();
    await offer(w.head.client, w.path, w.deputy.membership.id).expect(201);
    await expect(prisma.primaryAdminTransfer.deleteMany()).rejects.toThrow(/permission denied|denied/i);
  });
});
