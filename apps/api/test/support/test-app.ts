import type { Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { inject } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { PasswordService } from '../../src/auth/password.service.js';
import { configureApp } from '../../src/configure-app.js';
import { type Env, validateEnv } from '../../src/config/env.validation.js';
import type { MembershipStatus, UserStatus } from '../../src/generated/prisma/enums.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

export const ORIGIN = 'http://localhost:3000';
export const PASSWORD = 'correct horse battery';

/**
 * The real application against the real test database, as `smsys_app`.
 * Configuration comes from `overrides`, not from any .env file.
 */
export async function createTestApp(
  overrides: Record<string, string | number> = {},
  controllers: Type[] = [],
  customise: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
) {
  const storage = inject('storageConfig');
  const env = validateEnv({
    NODE_ENV: 'test',
    DATABASE_URL: inject('appDatabaseUrl'),
    ...storage,
    STORAGE_FORCE_PATH_STYLE: String(storage.STORAGE_FORCE_PATH_STYLE),
    LOGIN_FAILURES_PER_MINUTE: 10_000,
    SIGNUPS_PER_HOUR: 10_000,
    PUBLIC_REQUESTS_PER_MINUTE: 100_000,
    ACCOUNT_REQUESTS_PER_HOUR: 10_000,
    ACCOUNT_TOKEN_ATTEMPTS_PER_MINUTE: 10_000,
    ...overrides,
  });
  const config = { get: (key: keyof Env) => env[key] };

  const module = await customise(
    Test.createTestingModule({ imports: [AppModule], controllers }).overrideProvider(ConfigService).useValue(config),
  ).compile();

  const app = configureApp(module.createNestApplication<NestExpressApplication>());
  await app.init();
  return app;
}

/** The migrator, used to inspect and reset data that the application role cannot. */
export async function connectMigrator() {
  const client = new pg.Client({ connectionString: inject('migratorDatabaseUrl') });
  await client.connect();
  return client;
}

/** Empties every table except the migration history. */
export async function truncateAll(migrator: pg.Client) {
  const { rows } = await migrator.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
  );
  const tables = rows.map((row) => `"${row.tablename}"`).join(', ');
  await migrator.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
}

let passwordHash: Promise<string> | undefined;
const hashOfDefaultPassword = () => (passwordHash ??= new PasswordService().hash(PASSWORD));

/** Creates fixtures through the application role's own client. */
export class Fixtures {
  private counter = 0;

  constructor(private readonly prisma: PrismaService) {}

  private next(prefix: string) {
    return `${prefix}-${++this.counter}`;
  }

  school(name = this.next('School')) {
    return this.prisma.school.create({ data: { name } });
  }

  async user(
    options: { email?: string; status?: UserStatus; password?: string; fullName?: string; verified?: boolean; schoolId?: string } = {},
  ) {
    const passwordHash = options.password
      ? await new PasswordService().hash(options.password)
      : await hashOfDefaultPassword();
    return this.prisma.user.create({
      data: {
        fullName: options.fullName ?? 'Test User',
        email: options.email ?? `${this.next('user')}@example.test`,
        status: options.status,
        schoolId: options.schoolId,
        passwordHash,
        emailVerifiedAt: options.verified === false ? null : new Date(),
      },
    });
  }

  /** Makes the account that school's (an account has one school) and gives it a membership there. */
  async membership(userId: string, schoolId: string, status: MembershipStatus = 'ACTIVE') {
    await this.prisma.user.updateMany({ where: { id: userId, schoolId: null }, data: { schoolId } });
    return this.prisma.schoolMembership.create({ data: { userId, schoolId, status } });
  }

  schoolRole(schoolId: string, permissions: string[], key = this.next('role')) {
    return this.prisma.schoolRole.create({
      data: {
        schoolId,
        key,
        name: key,
        permissions: { create: permissions.map((permission) => ({ permission })) },
      },
    });
  }

  /** A school role held through a new ACTIVE membership. */
  async schoolMember(userId: string, schoolId: string, permissions: string[]) {
    const membership = await this.membership(userId, schoolId);
    const role = await this.schoolRole(schoolId, permissions);
    await this.prisma.schoolRoleAssignment.create({
      data: { schoolId, membershipId: membership.id, schoolRoleId: role.id },
    });
    return membership;
  }

  async platformRole(userId: string, permissions: string[], key = this.next('platform-role')) {
    const role = await this.prisma.platformRole.create({
      data: {
        key,
        name: key,
        permissions: { create: permissions.map((permission) => ({ permission })) },
      },
    });
    await this.prisma.platformRoleAssignment.create({
      data: { userId, platformRoleId: role.id },
    });
    return role;
  }
}

export interface Session {
  cookie: string;
  csrfToken: string;
  /** `name=value` pairs, ready for a Cookie header. */
  header: string;
}

export function cookiesOf(response: request.Response): string[] {
  const header = response.headers['set-cookie'];
  return Array.isArray(header) ? header : header ? [header] : [];
}

export async function login(
  app: NestExpressApplication,
  email: string,
  password = PASSWORD,
): Promise<Session> {
  // At their school's sign-in page if they have a school, as they would in the web app.
  const account = await app.get(PrismaService).user.findFirst({ where: { email }, select: { school: { select: { slug: true } } } });
  const response = await request(app.getHttpServer())
    .post('/auth/login')
    .set('Origin', ORIGIN)
    .send({ email, password, school: account?.school?.slug })
    .expect(200);

  const cookie = cookiesOf(response)[0];
  return { cookie, csrfToken: response.body.csrfToken, header: cookie.split(';')[0] };
}

/** An authenticated GET. */
export const get = (app: NestExpressApplication, path: string, session?: Session) => {
  const req = request(app.getHttpServer()).get(path);
  return session ? req.set('Cookie', session.header) : req;
};

export const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;
