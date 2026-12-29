import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { AccountMail } from '../src/auth/account-mail.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { UsersService } from '../src/users/users.service.js';
import { dataWorld } from './support/data-world.js';
import { captureMail } from './support/mail.js';
import { as } from './support/onboarding.js';
import { connectMigrator, createTestApp, PASSWORD, truncateAll } from './support/test-app.js';

const P = 'school.procurement.';
const APPROVE = `${P}requests.approve`;

/**
 * A requester may cancel a submitted request only while nobody else can approve it. Anything that could give someone
 * that ability takes turns with the cancellation, so it cannot slip in between the check and the change.
 */
describe('Procurement cancellation and access being granted', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let holder: pg.Client;
  let d: ReturnType<typeof dataWorld>;
  const mail = captureMail();

  beforeAll(async () => {
    app = await createTestApp({}, [], mail.install);
    prisma = app.get(PrismaService);
    migrator = await connectMigrator();
    holder = await connectMigrator();
    d = dataWorld(app);
  });
  beforeEach(async () => {
    await app.get(AccountMail).settled();
    await truncateAll(migrator);
    mail.sent.length = 0;
  });
  afterAll(async () => {
    await holder?.end();
    await migrator?.end();
    await app?.close();
  });

  const key = (schoolId: string) => `school-access:${schoolId}`;
  const waiting = async () => Number((await migrator.query(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)).rows[0].n);
  const blocked = () => vi.waitFor(async () => expect(await waiting()).toBe(1), { timeout: 4000, interval: 20 });

  /** Starts something while a cancellation's lock is held, and shows that it waits for it. */
  async function waitsForCancellation<T>(schoolId: string, start: () => PromiseLike<T>) {
    await holder.query('BEGIN');
    let done = false;
    const pending = Promise.resolve(start()).then((value) => { done = true; return value; });
    try {
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key(schoolId)]);
      await blocked();
      expect(done).toBe(false);
    } finally {
      await holder.query('COMMIT');
    }
    return pending;
  }

  async function school() {
    const w = await d.world();
    const admin = w.admin.client;
    const newcomer = await d.member(w.id, ['school.profile.read']);
    const path = `${w.base}/members/${newcomer.membership.id}`;
    return { ...w, client: admin, newcomer, path };
  }

  it('makes a cancellation wait for a grant under way, and then refuses it', async () => {
    const w = await d.world();
    const base = `${w.base}/procurement`;
    const admin = w.admin.client;
    const requester = await d.member(w.id, [`${P}requests.create`, `${P}requests.read_own`]);
    await prisma.staff.create({ data: { schoolId: w.id, firstName: 'Ama', lastName: 'Mensah', userId: requester.user.id } });
    const draft = (await admin.put(`${base}/approval-workflow/draft`).send({ levels: [{ name: 'Head' }], basedOn: null }).expect(200)).body.draft as { id: string };
    await admin.post(`${base}/approval-workflow/draft/activate`).send({ versionId: draft.id }).expect(200);
    const c = requester.client;
    const made = (await c.post(`${base}/requests`).send({ reason: 'Supplies' }).expect(201)).body;
    const lined = (await c.post(`${base}/requests/${made.id}/lines`).send({ description: 'Pen', unit: 'each', quantity: '1', expectedUpdatedAt: made.updatedAt }).expect(201)).body;
    const sent = (await c.post(`${base}/requests/${made.id}/submit`).send({ expectedUpdatedAt: lined.updatedAt }).expect(200)).body as { id: string; updatedAt: string };
    const roles = await prisma.schoolRolePermission.findMany({ where: { schoolId: w.id, permission: APPROVE } });
    await prisma.schoolRolePermission.deleteMany({ where: { schoolId: w.id, permission: APPROVE } });

    // A grant that has begun and not yet committed, as the application's grants begin.
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [key(w.id)]);
    await holder.query('INSERT INTO school_role_permissions (school_id, school_role_id, permission) VALUES ($1, $2, $3)', [w.id, roles[0].schoolRoleId, APPROVE]);
    const cancelling = c.post(`${base}/requests/${sent.id}/cancel`).send({ expectedUpdatedAt: sent.updatedAt }).then((r) => r);
    try {
      await blocked();
    } finally {
      await holder.query('COMMIT');
    }
    const answer = await cancelling;
    expect([answer.status, answer.body.code]).toEqual([409, 'REQUEST_CAN_BE_APPROVED']);
    expect((await prisma.procurementRequest.findUniqueOrThrow({ where: { id: sent.id } })).status).toBe('SUBMITTED');
  });

  it('holds back a change of roles', async () => {
    const w = await school();
    const answer = await waitsForCancellation(w.id, () => w.client.put(`${w.path}/roles`).send({ roles: ['approver'] }));
    expect(answer.status).toBe(204);
  });

  it('holds back the restoring of a membership', async () => {
    const w = await school();
    await prisma.schoolMembership.update({ where: { id: w.newcomer.membership.id }, data: { status: 'SUSPENDED' } });
    const answer = await waitsForCancellation(w.id, () => w.client.post(`${w.path}/status`).send({ status: 'ACTIVE' }));
    expect(answer.status).toBe(204);
  });

  it('holds back the taking up of an invitation', async () => {
    const w = await school();
    const invited = (await w.client.post(`${w.base}/member-invitations`).send({ fullName: 'New Approver', email: 'new.approver@example.test', role: 'approver' }).expect(201)).body as { invitationToken: string };
    const answer = await waitsForCancellation(w.id, () => as(app).post('/invitations/activate').send({ token: invited.invitationToken, password: PASSWORD }));
    expect(answer.status).toBe(201);
  });

  it('holds back the reactivating of an account', async () => {
    const w = await school();
    await prisma.user.update({ where: { id: w.newcomer.user.id }, data: { status: 'DEACTIVATED' } });
    await waitsForCancellation(w.id, () => app.get(UsersService).setStatus(w.newcomer.user.id, 'ACTIVE'));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: w.newcomer.user.id } })).status).toBe('ACTIVE');
  });

  it('holds back an email verification', async () => {
    const w = await school();
    await prisma.user.update({ where: { id: w.newcomer.user.id }, data: { emailVerifiedAt: null } });
    await w.newcomer.client.post('/account/verification').expect(200);
    await app.get(AccountMail).settled();
    const token = mail.token(w.newcomer.user.email);
    const answer = await waitsForCancellation(w.id, () => w.newcomer.client.post('/account/verify-email').send({ token }));
    expect(answer.status).toBe(204);
  });

  it('holds back a password reset, which verifies the address too', async () => {
    const w = await school();
    await as(app).post('/auth/password/forgot').send({ email: w.newcomer.user.email, school: (await prisma.school.findUniqueOrThrow({ where: { id: w.id } })).slug }).expect(200);
    await app.get(AccountMail).settled();
    const token = mail.token(w.newcomer.user.email);
    const answer = await waitsForCancellation(w.id, () => as(app).post('/auth/password/reset').send({ token, password: 'a different long password' }));
    expect(answer.status).toBe(200);
  });
});
