/**
 * Creates the first platform administrator and (re)syncs the platform role.
 * Platform administrators are created here; schools register through the web app.
 *
 *   pnpm admin:bootstrap                                   the default super administrator, if there is none
 *   pnpm admin:bootstrap --email you@example.com --name "Your Name"
 *
 * With no arguments (as `pnpm db:deploy` runs it) see default-admin.ts for who is created and when.
 * Otherwise the password is read from BOOTSTRAP_ADMIN_PASSWORD or asked for (hidden).
 * Runs with migration credentials (apps/api/.env.migrate), not the API's.
 * An existing account keeps its password.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { normalizeEmail } from '../auth/email.js';
import { checkPasswordPolicy, PasswordService } from '../auth/password.service.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { permissionCatalog } from '../access/permission-catalog.js';
import '../access/permissions/index.js';
import { defaultAdmin } from './default-admin.js';

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    let value = '';
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (char: string) => {
      if (char === '\n' || char === '\r' || char === '\u0004') {
        stdin.setRawMode?.(false);
        stdin.pause();
        stdin.off('data', onData);
        stdout.write('\n');
        resolve(value);
      } else if (char === '\u0003') {
        process.exit(130);
      } else if (char === '\u007f') {
        value = value.slice(0, -1);
      } else {
        value += char;
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const { values } = parseArgs({
    options: { email: { type: 'string' }, name: { type: 'string' } },
  });
  const byDefault = !values.email && !values.name;
  if (!byDefault && (!values.email || !values.name)) {
    throw new Error('Usage: --email <address> --name "<full name>"');
  }
  if (existsSync('.env.migrate')) process.loadEnvFile('.env.migrate');
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is not set (see .env.migrate.example)');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const passwords = new PasswordService();

  try {
    let wanted = byDefault ? defaultAdmin(process.env, url) : { email: values.email!, name: values.name!, password: process.env.BOOTSTRAP_ADMIN_PASSWORD };
    if (byDefault) {
      // An installation that already has an administrator keeps it; only the role's permissions are brought up to date.
      const existing = await prisma.platformRoleAssignment.findFirst({ where: { platformRole: { key: 'platform_admin' } }, select: { user: { select: { email: true, fullName: true } } } });
      if (existing) wanted = { email: existing.user.email, name: existing.user.fullName, password: undefined };
    }
    if (!wanted) {
      console.log('No platform administrator yet. Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD and run `pnpm admin:bootstrap`.');
      return;
    }
    const email = normalizeEmail(wanted.email);
    let user = await prisma.user.findFirst({ where: { email, schoolId: null } });
    if (!user) {
      const password = wanted.password ?? (await askHidden('Password: '));
      const problem = checkPasswordPolicy(password);
      if (problem) throw new Error(problem);
      user = await prisma.user.create({
        data: { fullName: wanted.name, email, passwordHash: await passwords.hash(password), emailVerifiedAt: new Date() },
      });
      console.log(`Created ${email}`);
    } else {
      console.log(`${email} already exists; its password is unchanged`);
    }

    const role = await prisma.platformRole.upsert({
      where: { key: 'platform_admin' },
      update: {},
      create: { key: 'platform_admin', name: 'Platform administrator' },
    });
    await prisma.platformRolePermission.deleteMany({ where: { platformRoleId: role.id } });
    await prisma.platformRolePermission.createMany({
      data: permissionCatalog
        .list('PLATFORM')
        .map(({ key }) => ({ platformRoleId: role.id, permission: key })),
    });
    await prisma.platformRoleAssignment.upsert({
      where: { userId_platformRoleId: { userId: user.id, platformRoleId: role.id } },
      update: {},
      create: { userId: user.id, platformRoleId: role.id },
    });
    await prisma.auditEvent.create({ data: { type: 'PLATFORM_ADMIN_BOOTSTRAPPED', userId: user.id, metadata: { via: 'cli' } } });
    console.log(`${email} is a platform administrator`);
  } finally {
    await prisma.$disconnect();
  }
}

await main();
