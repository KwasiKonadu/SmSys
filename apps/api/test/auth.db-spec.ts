import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { SessionService } from '../src/auth/session.service.js';
import { UsersService } from '../src/users/users.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  connectMigrator,
  cookiesOf,
  createTestApp,
  Fixtures,
  get,
  login,
  ORIGIN,
  PASSWORD,
  SESSION_TOKEN,
  truncateAll,
} from './support/test-app.js';

describe('Authentication', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;

  const post = (path: string, session?: { header: string; csrfToken: string }) => {
    const req = request(app.getHttpServer()).post(path).set('Origin', ORIGIN);
    return session ? req.set('Cookie', session.header).set('X-CSRF-Token', session.csrfToken) : req;
  };
  const attempt = (email: string, password: string) =>
    post('/auth/login').send({ email, password });
  const events = (type: string, userId?: string) =>
    prisma.auditEvent.findMany({ where: { type: type as never, userId }, orderBy: { occurredAt: 'asc' } });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    fixtures = new Fixtures(prisma);
    migrator = await connectMigrator();
  });
  beforeEach(() => truncateAll(migrator));
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  describe('login', () => {
    it('signs in, sets a session cookie and returns the user without secrets', async () => {
      const user = await fixtures.user({ email: 'ada@example.test', fullName: 'Ada Lovelace', verified: false });

      const response = await attempt('ada@example.test', PASSWORD).expect(200);

      expect(response.body.user).toEqual({
        id: user.id,
        fullName: 'Ada Lovelace',
        email: 'ada@example.test',
        status: 'ACTIVE',
        emailVerifiedAt: null,
        lastLoginAt: expect.any(String),
      });
      expect(response.body.csrfToken).toMatch(SESSION_TOKEN);
      expect(JSON.stringify(response.body)).not.toMatch(/password|argon2/i);
      expect(cookiesOf(response)).toHaveLength(1);
    });

    it('treats the email address case-insensitively and ignores surrounding space', async () => {
      await fixtures.user({ email: 'ada@example.test' });

      await attempt('  ADA@Example.TEST ', PASSWORD).expect(200);
    });

    it('records the last successful login', async () => {
      const user = await fixtures.user();
      expect(user.lastLoginAt).toBeNull();

      await attempt(user.email, PASSWORD).expect(200);

      expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).lastLoginAt).toBeInstanceOf(Date);
    });

    it('gives the same response for a wrong password and an unknown email', async () => {
      const user = await fixtures.user();

      const wrong = await attempt(user.email, 'not the password').expect(401);
      const unknown = await attempt('nobody@example.test', PASSWORD).expect(401);

      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.body.message).toBe('Invalid email or password');
      expect(cookiesOf(wrong)).toEqual([]);
    });

    it.each(['SUSPENDED', 'DEACTIVATED'] as const)(
      'refuses a %s account with the same generic response',
      async (status) => {
        const user = await fixtures.user({ status });

        const response = await attempt(user.email, PASSWORD).expect(401);

        expect(response.body.message).toBe('Invalid email or password');
        expect(cookiesOf(response)).toEqual([]);
        expect(await prisma.session.count()).toBe(0);
        const [event] = await events('LOGIN_FAILED', user.id);
        expect(event.metadata).toMatchObject({ reason: `account_${status.toLowerCase()}` });
      },
    );

    it.each([
      [{}],
      [{ email: 'ada@example.test' }],
      [{ email: 'not-an-email', password: PASSWORD }],
      [{ email: 'ada@example.test', password: '' }],
      [{ email: 'ada@example.test', password: 42 }],
    ])('rejects the malformed body %j', async (body) => {
      await post('/auth/login').send(body).expect(400);
    });
  });

  describe('session cookie', () => {
    it('is HttpOnly, SameSite=Lax and holds an unpredictable identifier', async () => {
      const user = await fixtures.user();

      const [cookie] = cookiesOf(await attempt(user.email, PASSWORD).expect(200));
      const [pair, ...attributes] = cookie.split('; ');

      expect(pair).toMatch(/^sid=[A-Za-z0-9_-]{43}$/);
      expect(attributes).toEqual(expect.arrayContaining(['Path=/', 'HttpOnly', 'SameSite=Lax']));
      expect(attributes).not.toContain('Secure');
      expect(attributes.some((a) => a.startsWith('Domain'))).toBe(false);
    });

    it('is Secure and host-locked when COOKIE_SECURE is on', async () => {
      const secure = await createTestApp({ COOKIE_SECURE: 'true' });
      try {
        const user = await fixtures.user();
        const response = await request(secure.getHttpServer())
          .post('/auth/login')
          .set('Origin', ORIGIN)
          .send({ email: user.email, password: PASSWORD })
          .expect(200);

        const [pair, ...attributes] = cookiesOf(response)[0].split('; ');
        expect(pair).toMatch(/^__Host-sid=/);
        expect(attributes).toEqual(expect.arrayContaining(['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']));
        expect(attributes.some((a) => a.startsWith('Domain'))).toBe(false);
      } finally {
        await secure.close();
      }
    });

    it('is never stored as given: the database holds only a hash', async () => {
      const user = await fixtures.user();
      const session = await login(app, user.email);

      const { rows } = await migrator.query('SELECT token_hash FROM sessions');
      expect(rows).toHaveLength(1);
      expect(session.header).not.toContain(rows[0].token_hash);
      expect(rows[0].token_hash).not.toBe(session.header.split('=')[1]);
    });
  });

  describe('current user', () => {
    it('returns the signed-in user and a CSRF token', async () => {
      const user = await fixtures.user();
      const session = await login(app, user.email);

      const response = await get(app, '/auth/me', session).expect(200);

      expect(response.body.user.email).toBe(user.email);
      expect(response.body.csrfToken).toBe(session.csrfToken);
      expect(JSON.stringify(response.body)).not.toMatch(/password|argon2/i);
    });

    it('requires a session', async () => {
      await get(app, '/auth/me').expect(401);
      await get(app, '/auth/me', { header: 'sid=garbage', csrfToken: '', cookie: '' }).expect(401);
      await get(app, '/auth/me/access').expect(401);
    });
  });

  describe('logout', () => {
    it('revokes the session and clears the cookie', async () => {
      const user = await fixtures.user();
      const session = await login(app, user.email);

      const response = await post('/auth/logout', session).expect(204);

      expect(cookiesOf(response)[0]).toMatch(/^sid=;/);
      await get(app, '/auth/me', session).expect(401);
      const stored = await prisma.session.findFirstOrThrow();
      expect(stored.revokedAt).toBeInstanceOf(Date);
      expect(stored.revocationReason).toBe('LOGOUT');
      expect(await events('LOGOUT', user.id)).toHaveLength(1);
    });
  });

  describe('session lifetime and revocation', () => {
    it('expires after the absolute lifetime', async () => {
      const user = await fixtures.user();
      const session = await login(app, user.email);
      await get(app, '/auth/me', session).expect(200);

      await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });

      await get(app, '/auth/me', session).expect(401);
    });

    it('expires after the idle period, and activity keeps it alive', async () => {
      const user = await fixtures.user();
      const session = await login(app, user.email);

      await prisma.session.updateMany({ data: { lastSeenAt: new Date(Date.now() - 119 * 60_000) } });
      await get(app, '/auth/me', session).expect(200);
      expect(Date.now() - (await prisma.session.findFirstOrThrow()).lastSeenAt.getTime()).toBeLessThan(60_000);

      await prisma.session.updateMany({ data: { lastSeenAt: new Date(Date.now() - 121 * 60_000) } });
      await get(app, '/auth/me', session).expect(401);
    });

    it('can be revoked on the server', async () => {
      const user = await fixtures.user();
      const first = await login(app, user.email);
      const second = await login(app, user.email);

      const revoked = await app.get(SessionService).revokeAllForUser(user.id, 'ADMIN');

      expect(revoked).toBe(2);
      await get(app, '/auth/me', first).expect(401);
      await get(app, '/auth/me', second).expect(401);
    });

    it.each(['SUSPENDED', 'DEACTIVATED'] as const)(
      'ends all sessions when the account becomes %s, and audits it',
      async (status) => {
        const user = await fixtures.user();
        const actor = await fixtures.user();
        const session = await login(app, user.email);

        await app.get(UsersService).setStatus(user.id, status, actor.id);

        await get(app, '/auth/me', session).expect(401);
        const [change] = await events('ACCOUNT_STATUS_CHANGED', user.id);
        expect(change).toMatchObject({ actorUserId: actor.id, metadata: { from: 'ACTIVE', to: status } });
        expect(await events('SESSIONS_REVOKED', user.id)).toHaveLength(1);
      },
    );

    it('stops a live session even if the status was changed behind its back', async () => {
      const user = await fixtures.user();
      const session = await login(app, user.email);

      await prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });

      await get(app, '/auth/me', session).expect(401);
    });
  });

  describe('session identifier rotation', () => {
    it('issues a new identifier at every login and ends the one presented', async () => {
      const user = await fixtures.user();
      const first = await login(app, user.email);

      const response = await post('/auth/login')
        .set('Cookie', first.header)
        .send({ email: user.email, password: PASSWORD })
        .expect(200);
      const second = cookiesOf(response)[0].split(';')[0];

      expect(second).not.toBe(first.header);
      await get(app, '/auth/me', first).expect(401);
      await get(app, '/auth/me', { ...first, header: second }).expect(200);
      expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(1);
    });

    it('does not adopt an identifier supplied by the client', async () => {
      const user = await fixtures.user();
      const planted = `sid=${'A'.repeat(43)}`;

      const response = await post('/auth/login')
        .set('Cookie', planted)
        .send({ email: user.email, password: PASSWORD })
        .expect(200);

      expect(cookiesOf(response)[0].split(';')[0]).not.toBe(planted);
      await get(app, '/auth/me', { header: planted, csrfToken: '', cookie: '' }).expect(401);
    });
  });

  describe('CSRF protection', () => {
    it('refuses state-changing requests without the CSRF token', async () => {
      const user = await fixtures.user();
      const session = await login(app, user.email);

      await post('/auth/logout').set('Cookie', session.header).expect(403);
      await post('/auth/logout').set('Cookie', session.header).set('X-CSRF-Token', 'wrong').expect(403);
      await get(app, '/auth/me', session).expect(200);
    });

    it('refuses a CSRF token from another session', async () => {
      const [a, b] = [await fixtures.user(), await fixtures.user()];
      const sessionA = await login(app, a.email);
      const sessionB = await login(app, b.email);

      await post('/auth/logout').set('Cookie', sessionA.header).set('X-CSRF-Token', sessionB.csrfToken).expect(403);
    });

    it.each([undefined, 'http://evil.example', 'http://localhost:3000.evil.example'])(
      'refuses state-changing requests from origin %s, even a login',
      async (origin) => {
        const user = await fixtures.user();
        const req = request(app.getHttpServer()).post('/auth/login');
        if (origin) req.set('Origin', origin);

        await req.send({ email: user.email, password: PASSWORD }).expect(403);
        expect(await prisma.session.count()).toBe(0);
      },
    );

    it('does not require a token for reads', async () => {
      const user = await fixtures.user();
      await get(app, '/auth/me', await login(app, user.email)).expect(200);
    });
  });

  describe('stored data', () => {
    it('never stores a plaintext password, in users or the audit log', async () => {
      const password = 'a very distinctive passphrase 12345';
      const user = await fixtures.user({ password });
      await attempt(user.email, 'wrong guess 99999999').expect(401);
      await attempt(user.email, password).expect(200);

      const { rows: users } = await migrator.query('SELECT password_hash FROM users');
      expect(users[0].password_hash).toMatch(/^\$argon2id\$/);
      const dump = JSON.stringify(
        (await migrator.query('SELECT * FROM users')).rows.concat(
          (await migrator.query('SELECT * FROM sessions')).rows,
          (await migrator.query('SELECT * FROM audit_events')).rows,
        ),
      );
      expect(dump).not.toContain(password);
      expect(dump).not.toContain('wrong guess 99999999');
    });

    it('audits sign-ins and failures without recording what was typed', async () => {
      const user = await fixtures.user();
      await attempt(user.email, 'wrong password').expect(401);
      await attempt('stranger@example.test', 'x').expect(401);
      await attempt(user.email, PASSWORD).expect(200);

      const all = await prisma.auditEvent.findMany({ orderBy: { occurredAt: 'asc' } });
      expect(all.map((e) => [e.type, (e.metadata as { reason?: string })?.reason])).toEqual([
        ['LOGIN_FAILED', 'wrong_password'],
        ['LOGIN_FAILED', 'unknown_account'],
        ['LOGIN_SUCCEEDED', undefined],
      ]);
      expect(JSON.stringify(all)).not.toContain('stranger@example.test');
    });
  });
});
