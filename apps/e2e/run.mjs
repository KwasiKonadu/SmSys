/**
 * Runs the browser tests against the real applications on throwaway resources.
 *
 *   pnpm test:browser [playwright arguments, e.g. --headed or -g "text"]
 *
 * Creates a database and a storage bucket of its own (the development database
 * is never connected to), applies the migrations, creates a platform
 * administrator, builds and starts the API and the web app on free ports, runs
 * Playwright, and removes everything again, including after a failure or ^C.
 * Requires the local PostgreSQL and storage from `pnpm db:up`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import pg from 'pg';

const root = fileURLToPath(new URL('../../', import.meta.url));
const apiDir = `${root}apps/api`;
const webDir = `${root}apps/web`;
const e2eDir = fileURLToPath(new URL('.', import.meta.url));

const fromFile = (file, name) => {
  const path = `${apiDir}/${file}`;
  const value = process.env[name] ?? (existsSync(path) ? parseEnv(readFileSync(path, 'utf8'))[name] : undefined);
  if (!value) throw new Error(`Set ${name} (see apps/api/${file}.example)`);
  return value;
};

const suffix = randomBytes(5).toString('hex');
const dbName = `smsys_browser_${suffix}`;
const bucket = `smsys-browser-${suffix}`;
const adminUrl = fromFile('.env.test', 'TEST_DATABASE_URL');
const migratorLogin = new URL(fromFile('.env.migrate', 'MIGRATION_DATABASE_URL'));
const appLogin = new URL(fromFile('.env', 'DATABASE_URL'));
const urlFor = (login) => {
  const url = new URL(adminUrl);
  url.username = login.username;
  url.password = login.password;
  url.pathname = `/${dbName}`;
  return url.href;
};

const storage = {
  STORAGE_ENDPOINT: fromFile('.env', 'STORAGE_ENDPOINT'),
  STORAGE_REGION: process.env.STORAGE_REGION ?? 'us-east-1',
  STORAGE_BUCKET: bucket,
  STORAGE_ACCESS_KEY_ID: fromFile('.env', 'STORAGE_ACCESS_KEY_ID'),
  STORAGE_SECRET_ACCESS_KEY: fromFile('.env', 'STORAGE_SECRET_ACCESS_KEY'),
  STORAGE_FORCE_PATH_STYLE: 'true',
};
const s3 = new S3Client({
  region: storage.STORAGE_REGION,
  endpoint: storage.STORAGE_ENDPOINT,
  forcePathStyle: true,
  credentials: { accessKeyId: storage.STORAGE_ACCESS_KEY_ID, secretAccessKey: storage.STORAGE_SECRET_ACCESS_KEY },
});

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });

const run = async (connectionString, statements) => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
};

const children = [];
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGTERM'); // The whole group: pnpm starts grandchildren.
    } catch {
      // Already gone.
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 800));
  try {
    await run(adminUrl, [`DROP DATABASE IF EXISTS "${dbName}"`]);
  } catch (error) {
    console.error(`Could not drop ${dbName}: ${error.message}`);
  }
  try {
    for (;;) {
      const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
      if (!listed.Contents?.length) break;
      await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: listed.Contents.map(({ Key }) => ({ Key })) } }));
    }
    await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
  } catch {
    // Never created.
  }
  s3.destroy();
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => cleanup().finally(() => process.exit(130)));
}

const sh = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`);
};

function start(name, command, args, options) {
  const child = spawn(command, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  child.on('exit', (code) => {
    if (!cleaned) console.error(`${name} exited (${code}):\n${output.slice(-2000)}`);
  });
  children.push(child);
  return child;
}

async function waitFor(url, what) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${what} did not become ready at ${url}`);
}

let exitCode = 1;
try {
  const apiPort = await freePort();
  const webPort = await freePort();
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const webUrl = `http://127.0.0.1:${webPort}`;
  const adminEmail = 'platform.admin@browser-test.example';
  const adminPassword = `Admin-${randomBytes(9).toString('hex')}!`;

  console.log(`Throwaway database ${dbName}, bucket ${bucket}`);
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  await run(adminUrl, [`CREATE DATABASE "${dbName}"`]);
  const owner = new URL(adminUrl);
  owner.pathname = `/${dbName}`;
  await run(owner.href, ['GRANT USAGE, CREATE ON SCHEMA public TO smsys_migrator WITH GRANT OPTION']);
  sh(`${apiDir}/node_modules/.bin/prisma`, ['migrate', 'deploy'], {
    cwd: apiDir,
    env: { ...process.env, MIGRATION_DATABASE_URL: urlFor(migratorLogin) },
  });

  console.log('Building the API and the web app');
  sh('pnpm', ['--filter', 'api', 'build'], { cwd: root });
  sh('pnpm', ['--filter', 'web', 'build'], { cwd: root, env: { ...process.env, API_URL: apiUrl } });

  sh('node', ['dist/cli/bootstrap-platform-admin.js', '--email', adminEmail, '--name', 'Platform Admin'], {
    cwd: apiDir,
    env: {
      ...process.env,
      MIGRATION_DATABASE_URL: urlFor(migratorLogin),
      BOOTSTRAP_ADMIN_PASSWORD: adminPassword,
    },
  });

  // A stand-in email gateway, in its own process: this one blocks while the tests run.
  const gatewayPort = await freePort();
  start('mail gateway', 'node', [fileURLToPath(new URL('./mail-gateway.mjs', import.meta.url)), String(gatewayPort)], {});
  await waitFor(`http://127.0.0.1:${gatewayPort}/`, 'The mail gateway');

  start('api', 'node', ['dist/main'], {
    cwd: apiDir,
    env: {
      ...process.env,
      PORT: String(apiPort),
      HOST: '127.0.0.1',
      DATABASE_URL: urlFor(appLogin),
      WEB_ORIGIN: webUrl,
      SIGNUPS_PER_HOUR: '1000',
      LOGIN_FAILURES_PER_MINUTE: '1000',
      ACCOUNT_REQUESTS_PER_HOUR: '1000',
      ACCOUNT_TOKEN_ATTEMPTS_PER_MINUTE: '1000',
      // Email goes to the stand-in; SMS and push are left unconfigured whatever the developer's .env says.
      EMAIL_PROVIDER_URL: `http://127.0.0.1:${gatewayPort}/send`,
      EMAIL_PROVIDER_TOKEN: '',
      EMAIL_FROM: 'school@browser-test.example',
      SMS_PROVIDER_URL: '',
      VAPID_PUBLIC_KEY: '',
      NOTIFICATION_WORKER_INTERVAL_MS: '500',
      DATA_WORKER_INTERVAL_MS: '500',
      ...storage,
    },
  });
  start('web', 'pnpm', ['exec', 'next', 'start', '-H', '127.0.0.1', '-p', String(webPort)], {
    cwd: webDir,
    env: { ...process.env, API_URL: apiUrl },
  });
  await waitFor(`${apiUrl}/health/ready`, 'The API');
  await waitFor(`${webUrl}/login`, 'The web app');

  const playwright = spawnSync('pnpm', ['exec', 'playwright', 'test', ...process.argv.slice(2).filter((arg, i) => !(i === 0 && arg === '--'))], {
    cwd: e2eDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      E2E_MAIL_URL: `http://127.0.0.1:${gatewayPort}/`,
      E2E_BASE_URL: webUrl,
      E2E_ADMIN_EMAIL: adminEmail,
      E2E_ADMIN_PASSWORD: adminPassword,
      // For what no screen can set up yet, such as an approval workflow. Always the throwaway database.
      E2E_DATABASE_URL: urlFor(appLogin),
    },
  });
  exitCode = playwright.status ?? 1;
} catch (error) {
  console.error(error.message);
} finally {
  await cleanup();
}
process.exit(exitCode);
