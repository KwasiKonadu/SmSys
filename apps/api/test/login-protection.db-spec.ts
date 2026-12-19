import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { AuditService } from '../src/audit/audit.service.js';
import { AuthMaintenance } from '../src/auth/auth-maintenance.service.js';
import {
  ACCOUNT_FAILURE_LIMIT,
  PAIR_FAILURE_LIMIT,
} from '../src/auth/login-protection.service.js';
import { runChecks, runExposureChecks } from '../src/cli/verify-deployment.js';
import { LoginProtection } from '../src/auth/login-protection.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  connectMigrator,
  createTestApp,
  Fixtures,
  get,
  login,
  ORIGIN,
  PASSWORD,
  truncateAll,
} from './support/test-app.js';

const OWNER = '198.51.100.10';
const ATTACKER = '203.0.113.66';

describe('Login protection', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;

  /** The test client plays the part of the trusted Next.js server. */
  const trustLoopback = { TRUST_PROXY: '127.0.0.0/8,::1' };

  const attempt = (
    target: NestExpressApplication,
    from: string | undefined,
    email: string,
    password: string,
  ) => {
    const req = request(target.getHttpServer()).post('/auth/login').set('Origin', ORIGIN);
    return (from ? req.set('X-Forwarded-For', from) : req).send({ email, password });
  };
  const wrong = (from: string, email: string) => attempt(app, from, email, 'wrong password');
  const right = (from: string, email: string) => attempt(app, from, email, PASSWORD);
  const storedFailures = (userId: string) => prisma.loginFailure.count({ where: { userId } });
  const addressesOf = (n: number) => Array.from({ length: n }, (_, i) => `192.0.2.${i + 1}`);

  beforeAll(async () => {
    app = await createTestApp(trustLoopback);
    prisma = app.get(PrismaService);
    fixtures = new Fixtures(prisma);
    migrator = await connectMigrator();
  });

  afterAll(async () => {
    await truncateAll(migrator);
    await migrator.end();
    await app.close();
  });

  beforeEach(async () => {
    await app.get(AuditService).flushSuppressed(true);
    await truncateAll(migrator);
  });

  describe('per account and client address', () => {
    it(`blocks an address after ${PAIR_FAILURE_LIMIT} failures, even for the right password`, async () => {
      const user = await fixtures.user();
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(ATTACKER, user.email).expect(401);

      const blocked = await right(ATTACKER, user.email).expect(401);
      expect(blocked.body.message).toBe('Invalid email or password');
      expect(blocked.headers['set-cookie']).toBeUndefined();
      expect(await prisma.session.count()).toBe(0);
    });

    it('leaves the owner signing in from another address while an attacker is blocked', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < 50; i++) await wrong(ATTACKER, user.email).expect(401);

      await right(OWNER, user.email).expect(200);
      // Refused attempts are not recorded, so hammering does not extend or deepen the block.
      expect(await storedFailures(user.id)).toBe(0 + PAIR_FAILURE_LIMIT);
    });

    it('lets a single attacker neither lock the owner out nor reach the account-wide limit', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < 40; i++) await wrong(ATTACKER, user.email);
      for (let round = 0; round < 3; round++) await right(OWNER, user.email).expect(200);
    });

    it('answers a blocked address like an unknown account', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(ATTACKER, user.email);

      const blocked = await right(ATTACKER, user.email);
      const unknown = await right(ATTACKER, 'nobody@example.test');

      expect(blocked.status).toBe(unknown.status);
      expect(blocked.body).toEqual(unknown.body);
      expect(blocked.headers['retry-after']).toBeUndefined();
      expect(unknown.headers['retry-after']).toBeUndefined();
    });

    it('is cleared for an address by a successful sign-in from it', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < PAIR_FAILURE_LIMIT - 1; i++) await wrong(OWNER, user.email);
      await wrong(ATTACKER, user.email);

      await right(OWNER, user.email).expect(200);

      // The owner's failures are gone; the attacker's are not.
      expect(await prisma.loginFailure.count({ where: { userId: user.id, clientAddress: OWNER } })).toBe(0);
      expect(await prisma.loginFailure.count({ where: { userId: user.id, clientAddress: ATTACKER } })).toBe(1);
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(OWNER, user.email).expect(401);
    });

    it('releases an address when its failures leave the window', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(ATTACKER, user.email);
      await right(ATTACKER, user.email).expect(401);

      await migrator.query(`UPDATE login_failures SET occurred_at = now() - interval '16 minutes'`);

      await right(ATTACKER, user.email).expect(200);
    });

    it('does not mix up accounts', async () => {
      const [ada, grace] = [await fixtures.user(), await fixtures.user()];
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(ATTACKER, ada.email);

      await right(ATTACKER, grace.email).expect(200);
    });

    it('treats addresses of one IPv6 /64 as one client', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) {
        await wrong(`2001:db8:5:6:${i}::1`, user.email).expect(401);
      }
      await right('2001:db8:5:6:ffff::9', user.email).expect(401);
      await right('2001:db8:5:7::1', user.email).expect(200);
    });
  });

  describe('across addresses', () => {
    const fillAccountLimit = async (email: string) => {
      const addresses = addressesOf(ACCOUNT_FAILURE_LIMIT / PAIR_FAILURE_LIMIT);
      for (const address of addresses) {
        for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(address, email).expect(401);
      }
    };

    it(`paces the account after ${ACCOUNT_FAILURE_LIMIT} failures from different addresses`, async () => {
      const user = await fixtures.user();
      await fillAccountLimit(user.email);

      const paced = await right(OWNER, user.email).expect(401);
      expect(paced.body.message).toBe('Invalid email or password');
      expect(await storedFailures(user.id)).toBe(ACCOUNT_FAILURE_LIMIT);
    });

    it('admits one attempt per pacing interval instead of locking the account', async () => {
      const user = await fixtures.user();
      await fillAccountLimit(user.email);
      await right(OWNER, user.email).expect(401);

      // The newest failures are older than the pacing interval.
      await migrator.query(`UPDATE login_failures SET occurred_at = occurred_at - interval '1 minute'`);

      await right(OWNER, user.email).expect(200);
    });

    it('releases the account entirely when the window has passed', async () => {
      const user = await fixtures.user();
      await fillAccountLimit(user.email);
      await migrator.query(`UPDATE login_failures SET occurred_at = now() - interval '16 minutes'`);

      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(OWNER, user.email).expect(401);
      const inWindow = await prisma.loginFailure.count({
        where: { userId: user.id, occurredAt: { gt: new Date(Date.now() - 15 * 60_000) } },
      });
      expect(inWindow).toBe(PAIR_FAILURE_LIMIT);
    });
  });

  describe('concurrency', () => {
    it('admits exactly the pair limit from parallel attempts at one address', async () => {
      const user = await fixtures.user();

      const responses = await Promise.all(
        Array.from({ length: 40 }, () => wrong(ATTACKER, user.email)),
      );

      expect(responses.every((r) => r.status === 401)).toBe(true);
      expect(await storedFailures(user.id)).toBe(PAIR_FAILURE_LIMIT);
      const checked = await prisma.auditEvent.count({
        where: { userId: user.id, type: 'LOGIN_FAILED', metadata: { path: ['reason'], equals: 'wrong_password' } },
      });
      expect(checked).toBe(PAIR_FAILURE_LIMIT);
    });

    it('does not let a parallel burst of the right password skip the limit', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(ATTACKER, user.email);

      const responses = await Promise.all(
        Array.from({ length: 20 }, () => right(ATTACKER, user.email)),
      );

      expect(responses.map((r) => r.status)).toEqual(Array(20).fill(401));
      expect(await prisma.session.count()).toBe(0);
    });

    it('admits exactly the account limit from parallel attempts across addresses', async () => {
      const user = await fixtures.user();
      const requests = addressesOf(8).flatMap((address) =>
        Array.from({ length: 10 }, () => wrong(address, user.email)),
      );

      const responses = await Promise.all(requests);

      expect(responses.every((r) => r.status === 401)).toBe(true);
      // 8 addresses x 5 would be 40: the account-wide limit caps it.
      expect(await storedFailures(user.id)).toBe(ACCOUNT_FAILURE_LIMIT);
    });

    it('lets the owner sign in in the middle of an attack from one address', async () => {
      const user = await fixtures.user();
      const [ownerResponse] = await Promise.all([
        right(OWNER, user.email),
        ...Array.from({ length: 30 }, () => wrong(ATTACKER, user.email)),
      ]);
      expect(ownerResponse.status).toBe(200);
    });
  });

  describe('per client address, failures per minute', () => {
    let limited: NestExpressApplication;

    beforeAll(async () => {
      limited = await createTestApp({ ...trustLoopback, LOGIN_FAILURES_PER_MINUTE: 3 });
    });
    afterAll(() => limited.close());

    it('does not count successful sign-ins', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < 10; i++) await attempt(limited, OWNER, user.email, PASSWORD).expect(200);
      for (let i = 0; i < 3; i++) await attempt(limited, OWNER, user.email, 'wrong password').expect(401);

      const response = await attempt(limited, OWNER, user.email, PASSWORD).expect(429);
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('counts failures for unknown accounts, and leaves other addresses alone', async () => {
      for (let i = 0; i < 3; i++) await attempt(limited, ATTACKER, `nobody${i}@example.test`, 'x').expect(401);

      await attempt(limited, ATTACKER, 'nobody@example.test', 'x').expect(429);
      await attempt(limited, '192.0.2.50', 'nobody@example.test', 'x').expect(401);
      await request(limited.getHttpServer()).get('/health').expect(200);
    });
  });

  describe('which address is believed', () => {
    const addressInAudit = async () => {
      const [event] = await prisma.auditEvent.findMany({ orderBy: { occurredAt: 'desc' }, take: 1 });
      return (event.metadata as { ip: string }).ip;
    };
    const failFrom = async (target: NestExpressApplication, headers: Record<string, string>) => {
      const req = request(target.getHttpServer())
        .post('/auth/login')
        .set('Origin', ORIGIN);
      for (const [name, value] of Object.entries(headers)) req.set(name, value);
      await req.send({ email: 'nobody@example.test', password: 'x' });
    };

    it('ignores forwarded headers when no proxy is trusted (the default)', async () => {
      const untrusting = await createTestApp({ LOGIN_FAILURES_PER_MINUTE: 3 });
      try {
        await failFrom(untrusting, { 'X-Forwarded-For': '198.51.100.77' });
        expect(await addressInAudit()).toMatch(/^(::ffff:)?127\.0\.0\.1$|^::1$/);

        // Changing the forged value does not change the bucket.
        for (let i = 0; i < 2; i++) await failFrom(untrusting, { 'X-Forwarded-For': `198.51.100.${i}` });
        await attempt(untrusting, '198.51.100.99', 'nobody@example.test', 'x').expect(429);
      } finally {
        await untrusting.close();
      }
    });

    it('ignores forwarded headers from a peer that is not trusted', async () => {
      const elsewhere = await createTestApp({ TRUST_PROXY: '203.0.113.0/24' });
      try {
        await failFrom(elsewhere, { 'X-Forwarded-For': '198.51.100.77' });
        expect(await addressInAudit()).not.toBe('198.51.100.77');
      } finally {
        await elsewhere.close();
      }
    });

    it('believes X-Forwarded-For from a trusted proxy', async () => {
      await failFrom(app, { 'X-Forwarded-For': '198.51.100.77' });
      expect(await addressInAudit()).toBe('198.51.100.77');
    });

    it('takes the address the trusted proxy added, not what the client put first', async () => {
      await failFrom(app, { 'X-Forwarded-For': '1.1.1.1, 2.2.2.2' });
      expect(await addressInAudit()).toBe('2.2.2.2');
    });

    it('never reads X-Real-IP or Forwarded', async () => {
      await failFrom(app, { 'X-Real-IP': '198.51.100.8', Forwarded: 'for=198.51.100.9' });
      expect(await addressInAudit()).not.toMatch(/198\.51\.100\./);
    });

    it('does not let a forged header choose the limiter identity when nobody is trusted', async () => {
      const untrusting = await createTestApp({ LOGIN_FAILURES_PER_MINUTE: 5 });
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 8; i++) {
          statuses.push((await attempt(untrusting, `198.51.100.${i}`, 'nobody@example.test', 'x')).status);
        }
        expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
      } finally {
        await untrusting.close();
      }
    });
  });

  describe('audit trail', () => {
    it('writes one event, then a count, for repeated refused attempts', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(ATTACKER, user.email);
      for (let i = 0; i < 25; i++) await right(ATTACKER, user.email).expect(401);
      await app.get(AuditService).flushSuppressed(true);

      const refused = await prisma.auditEvent.findMany({
        where: { userId: user.id, type: 'LOGIN_FAILED', metadata: { path: ['reason'], equals: 'locked_address' } },
      });
      expect(refused).toHaveLength(1);
      const [summary] = await prisma.auditEvent.findMany({
        where: { userId: user.id, type: 'LOGIN_ATTEMPTS_SUPPRESSED' },
      });
      expect(summary.metadata).toMatchObject({ reason: 'locked_address', count: 24, address: ATTACKER });
    });

    it('still records every attempt whose password was checked', async () => {
      const user = await fixtures.user();
      for (let i = 0; i < PAIR_FAILURE_LIMIT; i++) await wrong(ATTACKER, user.email);

      const events = await prisma.auditEvent.findMany({
        where: { userId: user.id, type: 'LOGIN_FAILED' },
      });
      expect(events).toHaveLength(PAIR_FAILURE_LIMIT);
    });

    it('records requests that hit the per-address limit once, with a count', async () => {
      const limited = await createTestApp({ ...trustLoopback, LOGIN_FAILURES_PER_MINUTE: 2 });
      try {
        for (let i = 0; i < 12; i++) await attempt(limited, ATTACKER, 'nobody@example.test', 'x');
        await limited.get(AuditService).flushSuppressed(true);

        const rows = await prisma.auditEvent.findMany({ orderBy: { occurredAt: 'asc' } });
        const limitedRows = rows.filter(
          (r) => r.type === 'LOGIN_FAILED' && (r.metadata as { reason?: string }).reason === 'rate_limited',
        );
        expect(limitedRows).toHaveLength(1);
        const summary = rows.find((r) => r.type === 'LOGIN_ATTEMPTS_SUPPRESSED')!;
        expect(summary.metadata).toMatchObject({ reason: 'rate_limited', count: 9 });
      } finally {
        await limited.close();
      }
    });
  });

  describe('cleanup', () => {
    const day = 24 * 60 * 60_000;
    const session = (userId: string, name: string, times: Record<string, Date | null>) =>
      prisma.session.create({
        data: {
          tokenHash: `hash-${name}`,
          userId,
          expiresAt: new Date(Date.now() + day),
          ...times,
        },
      });

    it('removes long-ended sessions and old failures, nothing that is still valid', async () => {
      const user = await fixtures.user();
      const live = await login(app, user.email);
      await session(user.id, 'expired-long-ago', { expiresAt: new Date(Date.now() - 30 * day), lastSeenAt: new Date(Date.now() - 31 * day) });
      await session(user.id, 'revoked-long-ago', { revokedAt: new Date(Date.now() - 30 * day) });
      await session(user.id, 'expired-yesterday', { expiresAt: new Date(Date.now() - day) });
      await session(user.id, 'revoked-yesterday', { revokedAt: new Date(Date.now() - day) });
      await session(user.id, 'valid-and-idle-recently', { lastSeenAt: new Date(Date.now() - 60 * 60_000) });
      await prisma.loginFailure.createMany({
        data: [{ userId: user.id, clientAddress: 'a' }, { userId: user.id, clientAddress: 'b' }],
      });
      await migrator.query(`UPDATE login_failures SET occurred_at = now() - interval '2 hours' WHERE client_address = 'a'`);

      const removed = await app.get(AuthMaintenance).runOnce();

      expect(removed).toEqual({ sessions: 2, loginFailures: 1, accountTokens: 0 });
      const names = (await prisma.session.findMany()).map((s) => s.tokenHash).filter((h) => h.startsWith('hash-'));
      expect(names.sort()).toEqual(['hash-expired-yesterday', 'hash-revoked-yesterday', 'hash-valid-and-idle-recently']);
      expect((await prisma.loginFailure.findMany()).map((f) => f.clientAddress)).toEqual(['b']);
      // The live session is untouched and still works.
      await get(app, '/auth/me', live).expect(200);
    });

    describe('retention boundary of 7 days', () => {
      const ago = (ms: number) => new Date(Date.now() - ms);
      const minute = 60_000;
      const kept = async () =>
        (await prisma.session.findMany()).map((s) => s.tokenHash.replace('hash-', '')).sort();

      it('removes sessions whose expiry passed more than 7 days ago, even if never ended', async () => {
        const user = await fixtures.user();
        await session(user.id, 'expired-8d', { expiresAt: ago(8 * day) });
        await session(user.id, 'expired-7d-and-1min', { expiresAt: ago(7 * day + minute) });
        await session(user.id, 'expired-6d-23h', { expiresAt: ago(7 * day - 60 * minute) });
        await session(user.id, 'expired-7d-minus-1min', { expiresAt: ago(7 * day - minute) });
        await session(user.id, 'expired-just-now', { expiresAt: ago(1000) });
        await session(user.id, 'still-valid', { expiresAt: new Date(Date.now() + day) });

        const { sessions } = await app.get(AuthMaintenance).runOnce();

        expect(sessions).toBe(2);
        expect(await kept()).toEqual(['expired-6d-23h', 'expired-7d-minus-1min', 'expired-just-now', 'still-valid']);
      });

      it('removes sessions explicitly ended more than 7 days ago', async () => {
        const user = await fixtures.user();
        await session(user.id, 'revoked-8d', { revokedAt: ago(8 * day) });
        await session(user.id, 'revoked-7d-and-1min', { revokedAt: ago(7 * day + minute) });
        await session(user.id, 'revoked-7d-minus-1min', { revokedAt: ago(7 * day - minute) });
        await session(user.id, 'revoked-just-now', { revokedAt: ago(1000) });

        const { sessions } = await app.get(AuthMaintenance).runOnce();

        expect(sessions).toBe(2);
        expect(await kept()).toEqual(['revoked-7d-minus-1min', 'revoked-just-now']);
      });

      it('removes a session that was ended recently but expired long ago, and the reverse', async () => {
        const user = await fixtures.user();
        await session(user.id, 'revoked-now-expired-8d', { revokedAt: ago(1000), expiresAt: ago(8 * day) });
        await session(user.id, 'revoked-8d-still-valid-expiry', { revokedAt: ago(8 * day) });
        await session(user.id, 'revoked-now-expiry-ahead', { revokedAt: ago(1000) });

        await app.get(AuthMaintenance).runOnce();

        expect(await kept()).toEqual(['revoked-now-expiry-ahead']);
      });

      it('keeps active sessions however long they have been idle, since idleness is enforced on use', async () => {
        const user = await fixtures.user();
        await session(user.id, 'idle-30d-not-expired', { lastSeenAt: ago(30 * day) });
        await session(user.id, 'active', { lastSeenAt: ago(minute) });

        await app.get(AuthMaintenance).runOnce();

        expect(await kept()).toEqual(['active', 'idle-30d-not-expired']);
      });

      it('removes more than one batch', async () => {
        const user = await fixtures.user();
        await prisma.session.createMany({
          data: Array.from({ length: 2300 }, (_, i) => ({
            tokenHash: `hash-bulk-${i}`,
            userId: user.id,
            expiresAt: ago(10 * day),
          })),
        });
        await session(user.id, 'keep', { expiresAt: ago(day) });

        const { sessions } = await app.get(AuthMaintenance).runOnce();

        expect(sessions).toBe(2300);
        expect(await kept()).toEqual(['keep']);
      });
    });

    it('does not change which sessions are accepted', async () => {
      const user = await fixtures.user();
      const live = await login(app, user.email);
      await app.get(AuthMaintenance).runOnce();
      await get(app, '/auth/me', live).expect(200);

      await prisma.session.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await app.get(AuthMaintenance).runOnce();
      await get(app, '/auth/me', live).expect(401);
    });

    it('can run more than once and in parallel', async () => {
      const maintenance = app.get(AuthMaintenance);
      await expect(Promise.all([maintenance.runOnce(), maintenance.runOnce()])).resolves.toBeDefined();
    });
  });
  it('holds one connection, not the whole pool, while attempts on an account wait', async () => {
    const user = await fixtures.user({ email: 'burst@example.test' });
    const protection = app.get(LoginProtection);
    const holder = await connectMigrator();
    try {
      // Stands for a slow burst: the account's lock is taken for longer than a transaction waits for a connection.
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [user.id]);
      const attempts = Promise.allSettled(Array.from({ length: 30 }, (_, i) => protection.reserveAttempt(user.id, `192.0.2.${i}`)));
      await new Promise((resolve) => setTimeout(resolve, 2500));
      // Everything else still has a connection to use.
      await expect(prisma.user.count()).resolves.toBeGreaterThan(0);
      await holder.query('COMMIT');
      expect((await attempts).filter((a) => a.status === 'rejected')).toEqual([]);
    } finally {
      await holder.end();
    }
  }, 30_000);
});

describe('Deployment verification tool', () => {
  const servers: NestExpressApplication[] = [];
  afterAll(async () => {
    for (const server of servers) await server.close();
  });

  const listen = async (overrides: Record<string, string | number>) => {
    const server = await createTestApp(overrides);
    await server.listen(0, '127.0.0.1');
    servers.push(server);
    return (await server.getUrl()).replace('[::1]', '127.0.0.1');
  };

  it('passes when forged headers are not believed and direct access is closed', async () => {
    const url = await listen({ LOGIN_FAILURES_PER_MINUTE: 4 });

    const results = await runChecks({
      ingress: url,
      loginPath: '/auth/login',
      origin: ORIGIN,
      limit: 4,
      api: 'http://127.0.0.1:1',
      web: 'http://127.0.0.1:1',
      timeoutMs: 2000,
    });

    expect(results.map((r) => r.status)).toEqual(['pass', 'pass', 'pass']);
  });

  it('fails when a forged X-Forwarded-For is believed', async () => {
    // The tool's machine is loopback, which this misconfigured API trusts.
    const url = await listen({ LOGIN_FAILURES_PER_MINUTE: 4, TRUST_PROXY: '127.0.0.0/8,::1' });

    const [forged] = await runChecks({ ingress: url, loginPath: '/auth/login',
      origin: ORIGIN, limit: 4 });

    expect(forged.status).toBe('fail');
    expect(forged.detail).toMatch(/FORGED ADDRESSES ARE BELIEVED/);
  });

  it('fails when the API can be reached directly', async () => {
    const url = await listen({ LOGIN_FAILURES_PER_MINUTE: 4 });

    const results = await runChecks({ ingress: url, loginPath: '/auth/login',
      origin: ORIGIN, limit: 4, api: url });

    expect(results.find((r) => r.name === 'direct access to the API')?.status).toBe('fail');
  });

  it('does not call a wrong ingress address a pass', async () => {
    const url = await listen({ LOGIN_FAILURES_PER_MINUTE: 4 });

    const [forged] = await runChecks({ ingress: url, loginPath: '/nowhere',
      origin: ORIGIN, limit: 4 });

    expect(forged.status).toBe('fail');
    expect(forged.detail).toMatch(/inconclusive/);
  });

  it('checks what the public address exposes, and fails on an open bucket or a missing header', async () => {
    const url = await listen({});
    const results = await runExposureChecks({ ingress: url, loginPath: '/auth/login', storage: `${url}/health`, timeoutMs: 2000 });
    expect(Object.fromEntries(results.map((r) => [r.name, r.status]))).toEqual({
      HTTPS: 'skipped',
      // The API alone sends no frame protection; the web app and ingress do.
      'security headers': 'fail',
      'anonymous access to private data': 'pass',
      'cross-origin requests': 'pass',
      readiness: 'pass',
      'anonymous access to document storage': 'fail',
    });
    const [plain] = await runExposureChecks({ ingress: 'http://school.example.invalid', timeoutMs: 500 });
    expect(plain.status).toBe('fail');
  });
});
