import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountMail } from '../src/auth/account-mail.js';
import { AuthMaintenance } from '../src/auth/auth-maintenance.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { captureMail } from './support/mail.js';
import { as, type Client } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, get, login, PASSWORD, truncateAll } from './support/test-app.js';

const NEW_PASSWORD = 'a different long password';

describe('account lifecycle', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let fixtures: Fixtures;
  const mail = captureMail();
  const logged: string[] = [];

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
    app = await createTestApp({}, [], mail.install);
    prisma = app.get(PrismaService);
    migrator = await connectMigrator();
  });
  beforeEach(async () => {
    await settled();
    await truncateAll(migrator);
    mail.sent.length = 0;
    fixtures = new Fixtures(prisma);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
    vi.restoreAllMocks();
  });

  const settled = () => app.get(AccountMail).settled();
  const forgot = async (email: string) => {
    const response = await as(app).post('/auth/password/forgot').send({ email });
    await settled();
    return response;
  };
  const reset = (token: string, password = NEW_PASSWORD) => as(app).post('/auth/password/reset').send({ token, password });
  /** Lets another message be requested without waiting out the per-minute limit. */
  const aMinuteLater = () => migrator.query(`UPDATE account_tokens SET created_at = created_at - interval '61 seconds'`);
  const events = (type: string) => prisma.auditEvent.findMany({ where: { type: type as never } });
  const signIn = (email: string, password: string) => as(app).post('/auth/login').send({ email, password });

  describe('password recovery', () => {
    it('answers the same whether or not the address has an account, and emails only the real one', async () => {
      await fixtures.user({ email: 'real@example.test' });
      await fixtures.user({ email: 'disabled@example.test', status: 'DEACTIVATED' });
      const answers = [];
      for (const email of ['real@example.test', 'nobody@example.test', 'disabled@example.test']) {
        const response = await forgot(email);
        answers.push([response.status, response.body]);
      }
      expect(answers).toEqual(Array(3).fill([200, { emailDelivery: true }]));
      expect(mail.sent.map((m) => m.to)).toEqual(['real@example.test']);
    });

    it('changes the password once, ends every session, tells the holder, and records it without secrets', async () => {
      const user = await fixtures.user({ email: 'ama@example.test', verified: false });
      const first = await login(app, user.email);
      const second = await login(app, user.email);
      await forgot('  AMA@example.test ');
      const token = mail.token(user.email);
      const [stored] = await prisma.accountToken.findMany();
      expect(stored.tokenHash).not.toContain(token);
      expect(mail.sent[0].body).toContain('http://localhost:3000/reset-password#token=');

      await reset(token).expect(200);
      await settled();
      await get(app, '/auth/me', first).expect(401);
      await get(app, '/auth/me', second).expect(401);
      await signIn(user.email, PASSWORD).expect(401);
      await signIn(user.email, NEW_PASSWORD).expect(200);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerifiedAt).not.toBeNull();
      expect(mail.to(user.email).at(-1)!.subject).toBe('Your password was changed');

      const again = await reset(token, 'yet another long password').expect(400);
      expect(again.body.code).toBe('LINK_NOT_VALID');
      expect((await events('PASSWORD_RESET_COMPLETED'))[0].metadata).toMatchObject({ sessionsRevoked: 2 });
      expect(await events('PASSWORD_RESET_REQUESTED')).toHaveLength(1);
      const trail = JSON.stringify(await prisma.auditEvent.findMany()) + logged.join('\n') + JSON.stringify(again.body);
      for (const secret of [token, NEW_PASSWORD, stored.tokenHash]) expect(trail).not.toContain(secret);
    });

    it('refuses unknown, expired, superseded and weak attempts, leaving the password as it was', async () => {
      const user = await fixtures.user({ email: 'ama@example.test' });
      await reset('x'.repeat(43)).expect(400);
      await forgot(user.email);
      const older = mail.token(user.email);
      await aMinuteLater();
      await forgot(user.email);
      const newer = mail.token(user.email);
      expect(newer).not.toBe(older);
      await reset(older).expect(400);
      await reset(newer, 'short').expect(400);
      await migrator.query(`UPDATE account_tokens SET expires_at = now() - interval '1 second'`);
      await reset(newer).expect(400);
      await signIn(user.email, PASSWORD).expect(200);
    });

    it('lets exactly one of several simultaneous uses of a link change the password', async () => {
      const user = await fixtures.user({ email: 'ama@example.test' });
      await forgot(user.email);
      const token = mail.token(user.email);
      const passwords = [1, 2, 3, 4].map((n) => `concurrent password ${n}`);
      const results = await Promise.all(passwords.map((password) => reset(token, password)));
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 400, 400, 400]);
      expect(await events('PASSWORD_RESET_COMPLETED')).toHaveLength(1);
      const winner = passwords[results.findIndex((r) => r.status === 200)];
      await signIn(user.email, winner).expect(200);
    });

    it('limits how often an account is emailed, however the requests arrive', async () => {
      await fixtures.user({ email: 'ama@example.test' });
      await Promise.all(Array.from({ length: 6 }, () => as(app).post('/auth/password/forgot').send({ email: 'ama@example.test' }).expect(200)));
      await settled();
      expect(mail.sent).toHaveLength(1);
      for (let i = 0; i < 7; i++) {
        await aMinuteLater();
        await forgot('ama@example.test');
      }
      expect(mail.sent).toHaveLength(5);
    });

    it('limits requests and link attempts per client address, and needs an allowed origin', async () => {
      const limited = await createTestApp({ ACCOUNT_REQUESTS_PER_HOUR: 2, ACCOUNT_TOKEN_ATTEMPTS_PER_MINUTE: 3 }, [], mail.install);
      try {
        const ask = () => as(limited).post('/auth/password/forgot').send({ email: 'nobody@example.test' });
        await ask().expect(200);
        await ask().expect(200);
        await ask().expect(429);
        const guess = () => as(limited).post('/auth/password/reset').send({ token: 'y'.repeat(43), password: NEW_PASSWORD });
        for (let i = 0; i < 3; i++) await guess().expect(400);
        await guess().expect(429);
        await as(limited).post('/auth/password/forgot').set('Origin', 'https://elsewhere.test').send({ email: 'a@b.test' }).expect(403);
      } finally {
        await limited.close();
      }
    });

    it('says so, for everyone alike, when email cannot be delivered', async () => {
      const without = await createTestApp();
      try {
        await fixtures.user({ email: 'ama@example.test' });
        for (const email of ['ama@example.test', 'nobody@example.test']) {
          const response = await as(without).post('/auth/password/forgot').send({ email }).expect(200);
          expect(response.body).toEqual({ emailDelivery: false });
        }
        await without.get(AccountMail).settled();
        expect(await prisma.accountToken.count()).toBe(0);
      } finally {
        await without.close();
      }
    });

    it('removes old links some days after they expire', async () => {
      await fixtures.user({ email: 'ama@example.test' });
      await forgot('ama@example.test');
      expect((await app.get(AuthMaintenance).runOnce()).accountTokens).toBe(0);
      await migrator.query(`UPDATE account_tokens SET expires_at = now() - interval '8 days'`);
      expect((await app.get(AuthMaintenance).runOnce()).accountTokens).toBe(1);
    });
  });

  /** An account that signed up, with its session. */
  async function signedUp(email: string) {
    await as(app).post('/onboarding/accounts').send({ fullName: 'New Person', email, password: PASSWORD }).expect(201);
    await settled();
    return as(app, await login(app, email));
  }
  const verify = (client: Client, token: string) => client.post('/account/verify-email').send({ token });
  const verifiedAt = async (email: string) => (await prisma.user.findFirstOrThrow({ where: { email } })).emailVerifiedAt;

  describe('email verification', () => {
    it('verifies a new account through the link it was sent, once', async () => {
      const client = await signedUp('new@example.test');
      expect(await verifiedAt('new@example.test')).toBeNull();
      const token = mail.token('new@example.test');
      await verify(client, token).expect(204);
      expect(await verifiedAt('new@example.test')).not.toBeNull();
      await verify(client, token).expect(400);
      const again = await client.post('/account/verification').expect(200);
      expect(again.body).toEqual({ status: 'already_verified' });
      expect(await events('EMAIL_VERIFIED')).toHaveLength(1);
    });

    it('can only be completed by the account the link was sent for', async () => {
      const squatter = await signedUp('victim@example.test');
      const token = mail.token('victim@example.test');
      await as(app).post('/account/verify-email').send({ token }).expect(401);
      const other = await signedUp('other@example.test');
      await verify(other, token).expect(400);
      expect(await verifiedAt('victim@example.test')).toBeNull();
      await verify(squatter, token).expect(204);
    });

    it('refuses expired and superseded links, limits resending, and survives a simultaneous double use', async () => {
      const client = await signedUp('new@example.test');
      const first = mail.token('new@example.test');
      await client.post('/account/verification').expect(429);
      await aMinuteLater();
      await client.post('/account/verification').expect(200);
      await settled();
      const second = mail.token('new@example.test');
      await verify(client, first).expect(400);
      await migrator.query(`UPDATE account_tokens SET expires_at = now() - interval '1 second'`);
      await verify(client, second).expect(400);
      await aMinuteLater();
      await client.post('/account/verification').expect(200);
      await settled();
      const third = mail.token('new@example.test');
      const results = await Promise.all([verify(client, third), verify(client, third), verify(client, third)]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([204, 400, 400]);
      expect(await events('EMAIL_VERIFIED')).toHaveLength(1);
    });

    it('grants nothing by itself', async () => {
      const client = await signedUp('new@example.test');
      const school = await fixtures.school();
      await verify(client, mail.token('new@example.test')).expect(204);
      await client.get(`/schools/${school.id}/roles`).expect(404);
      const access = await client.get('/auth/me/access').expect(200);
      expect(access.body.schools).toEqual([]);
      expect(access.body.platform.permissions).toEqual([]);
    });
  });

  describe('school access before verification', () => {
    async function member(options: { grandfathered?: boolean } = {}) {
      const user = await fixtures.user({ email: 'm@school.test', verified: false });
      const school = await fixtures.school();
      const membership = await fixtures.schoolMember(user.id, school.id, ['school.roles.read']);
      if (options.grandfathered) await migrator.query(`UPDATE school_memberships SET requires_verified_email = false`);
      return { user, school, membership, client: as(app, await login(app, user.email)) };
    }

    it('keeps an unverified member out, says why, and lets them in once verified', async () => {
      const { school, client } = await member();
      const refused = await client.get(`/schools/${school.id}/roles`).expect(403);
      expect(refused.body.code).toBe('EMAIL_NOT_VERIFIED');
      const access = await client.get('/auth/me/access').expect(200);
      expect(access.body.schools[0]).toMatchObject({ emailVerificationRequired: true, permissions: [] });
      await client.post(`/schools/${school.id}/notifications/preferences`).send({}).expect((r) => expect([403, 404]).toContain(r.status));

      await client.post('/account/verification').expect(200);
      await settled();
      await verify(client, mail.token('m@school.test')).expect(204);
      await client.get(`/schools/${school.id}/roles`).expect(200);
    });

    it('does not interrupt someone who was a member before verification was required', async () => {
      const { school, client } = await member({ grandfathered: true });
      await client.get(`/schools/${school.id}/roles`).expect(200);
    });

    it('makes a changed address prove itself again, and ends sessions and earlier links', async () => {
      const { user, school, client } = await member({ grandfathered: true });
      await client.post('/account/verification').expect(200);
      await settled();
      const oldLink = mail.token(user.email);

      await client.post('/account/email').send({ email: 'moved@school.test', password: 'not my password' }).expect(403);
      await fixtures.membership((await fixtures.user({ email: 'taken@school.test' })).id, school.id);
      await client.post('/account/email').send({ email: 'taken@school.test', password: PASSWORD }).expect(409);
      await client.post('/account/email').send({ email: 'Moved@School.test', password: PASSWORD }).expect(204);
      await settled();
      await client.get('/auth/me').expect(401);
      await signIn(user.email, PASSWORD).expect(401);
      expect(mail.to(user.email).at(-1)!.subject).toBe('Your email address was changed');

      const moved = as(app, await login(app, 'moved@school.test'));
      await moved.get(`/schools/${school.id}/roles`).expect(403);
      await verify(moved, oldLink).expect(400);
      await verify(moved, mail.token('moved@school.test')).expect(204);
      await moved.get(`/schools/${school.id}/roles`).expect(200);
      expect((await events('EMAIL_CHANGED'))[0].metadata).toEqual({ from: 'm***@school.test', to: 'm***@school.test' });
    });

    it('voids a password link sent to an address the account has left', async () => {
      const user = await fixtures.user({ email: 'ama@example.test' });
      await forgot(user.email);
      const token = mail.token(user.email);
      const client = as(app, await login(app, user.email));
      await client.post('/account/email').send({ email: 'ama.new@example.test', password: PASSWORD }).expect(204);
      await reset(token).expect(400);
    });
  });
});
