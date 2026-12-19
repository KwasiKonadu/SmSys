import { isIP } from 'node:net';
import { z } from 'zod';
import { storageShape } from '../storage/storage.config.js';

const boolean = z.enum(['true', 'false']).transform((value) => value === 'true');

/** One IPv4 or IPv6 address, or a CIDR range such as 10.0.0.0/8. */
export function isAddressOrCidr(value: string): boolean {
  const [address, prefix, ...rest] = value.split('/');
  const version = isIP(address);
  if (!version || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128);
}

const trustedProxies = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  )
  .refine((entries) => entries.every(isAddressOrCidr), {
    message:
      'must be a comma-separated list of IP addresses or CIDR ranges (not a number of hops, not "true")',
  });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  /**
   * Interface to listen on. Loopback by default, so the API is not reachable
   * from other machines. Set it to a private address or 0.0.0.0 only where
   * network rules restrict who can connect (docs/development/deployment-security.md).
   */
  HOST: z.string().min(1).default('127.0.0.1'),
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\/./, 'must be a postgresql:// connection string'),
  /** Origins allowed to send state-changing requests, separated by commas. */
  WEB_ORIGIN: z.string().min(1).default('http://localhost:3000'),
  /** Defaults to true in production. */
  COOKIE_SECURE: boolean.optional(),
  /**
   * Addresses or CIDR ranges of the servers that connect directly to the API
   * and may tell it the client's address in X-Forwarded-For (the Next.js
   * server). Empty trusts nobody, and forwarded headers are ignored.
   */
  TRUST_PROXY: trustedProxies,
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).max(1440).default(120),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(720).default(12),
  /** Per client address: requests to the public unsubscribe pages, and wrong SMS webhook secrets. */
  PUBLIC_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(100000).default(120),
  /** Accounts that may be created per client address per hour. */
  SIGNUPS_PER_HOUR: z.coerce.number().int().min(1).max(10000).default(10),
  /** Per client address: password recovery requests per hour. */
  ACCOUNT_REQUESTS_PER_HOUR: z.coerce.number().int().min(1).max(10000).default(20),
  /** Per client address: reset and verification links tried per minute. */
  ACCOUNT_TOKEN_ATTEMPTS_PER_MINUTE: z.coerce.number().int().min(1).max(10000).default(20),
  /** Failed sign-in attempts allowed per client address per minute. */
  LOGIN_FAILURES_PER_MINUTE: z.coerce.number().int().min(1).max(10000).default(30),
  /** Notification providers. A channel without its settings is reported as unavailable. */
  EMAIL_PROVIDER_URL: z.url().optional(),
  EMAIL_PROVIDER_TOKEN: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(3).optional(),
  SMS_PROVIDER_URL: z.url().optional(),
  SMS_PROVIDER_TOKEN: z.string().min(1).optional(),
  SMS_FROM: z.string().min(2).optional(),
  /** Lets the SMS gateway report replies such as STOP to POST /webhooks/sms, as a bearer token. */
  SMS_INBOUND_SECRET: z.string().min(32).optional(),
  VAPID_PUBLIC_KEY: z.string().min(80).optional(),
  VAPID_PRIVATE_KEY: z.string().min(40).optional(),
  VAPID_SUBJECT: z.string().regex(/^(mailto:|https:)/).optional(),
  /** 32 random bytes, base64. Encrypts push subscriptions. */
  NOTIFICATION_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64').optional(),
  PUSH_ALLOWED_HOSTS: z.string().min(1).optional(),
  /** How often the notification worker looks for work. 0 turns it off; it is off in tests unless set. */
  NOTIFICATION_WORKER_INTERVAL_MS: z.coerce.number().int().min(0).max(600_000).optional(),
  NOTIFICATION_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /** How often the import and export worker looks for work. 0 turns it off; it is off in tests unless set. */
  DATA_WORKER_INTERVAL_MS: z.coerce.number().int().min(0).max(600_000).optional(),
  IMPORT_MAX_BYTES: z.coerce.number().int().min(1024).max(20 * 1024 * 1024).default(5 * 1024 * 1024),
  /** What an XLSX workbook may unpack to. */
  IMPORT_MAX_EXPANDED_BYTES: z.coerce.number().int().min(1024).max(200 * 1024 * 1024).default(50 * 1024 * 1024),
  IMPORT_MAX_ROWS: z.coerce.number().int().min(1).max(100_000).default(20_000),
  /** After this, an import's source file and row contents are removed; counts and history stay. */
  IMPORT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  EXPORT_MAX_ROWS: z.coerce.number().int().min(1).max(500_000).default(100_000),
  /** Rows of any one table in a whole-school package, which is read a page at a time. */
  EXPORT_PACKAGE_MAX_ROWS: z.coerce.number().int().min(1).max(20_000_000).default(5_000_000),
  EXPORT_MAX_BYTES: z.coerce.number().int().min(1024).max(500 * 1024 * 1024).default(100 * 1024 * 1024),
  EXPORT_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(72),
  /** Document storage (S3-compatible). */
  ...storageShape,
});

export type Env = Omit<z.output<typeof schema>, 'COOKIE_SECURE' | 'NOTIFICATION_WORKER_INTERVAL_MS' | 'DATA_WORKER_INTERVAL_MS'> & {
  COOKIE_SECURE: boolean;
  NOTIFICATION_WORKER_INTERVAL_MS: number;
  DATA_WORKER_INTERVAL_MS: number;
};

export function validateEnv(config: Record<string, unknown>) {
  // An empty value in an env file means "not set" for the optional provider settings.
  const given = Object.fromEntries(Object.entries(config).filter(([k, v]) => !(v === '' && /^(EMAIL|SMS|VAPID|NOTIFICATION|PUSH)_/.test(k))));
  const result = schema.safeParse(given);

  if (!result.success) {
    // Names and messages only: the input can contain passwords.
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration. ${problems}`);
  }

  const env = result.data;
  const problems: string[] = [];
  // The API must never run as a role that can change the schema.
  if (['postgres', 'smsys_migrator'].includes(new URL(env.DATABASE_URL).username)) problems.push('DATABASE_URL: use the runtime role, not the superuser or the migrator');
  // Trusting every address lets any client choose its own.
  if (env.TRUST_PROXY.some((entry) => entry.endsWith('/0'))) problems.push('TRUST_PROXY: list the web server addresses, never every address');
  if (env.NODE_ENV === 'production') {
    // Development defaults and plain HTTP must not reach a real deployment unnoticed.
    if (!config.WEB_ORIGIN) problems.push('WEB_ORIGIN: set it in production');
    const insecure = parseOrigins(env.WEB_ORIGIN).some((origin) => !/^https:|^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin));
    if (insecure) problems.push('WEB_ORIGIN: use https in production');
    problems.push(...productionProblems(config, env));
  }
  if (problems.length) throw new Error(`Invalid environment configuration. ${problems.join('; ')}`);
  return {
    ...config,
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    NOTIFICATION_WORKER_INTERVAL_MS: env.NOTIFICATION_WORKER_INTERVAL_MS ?? (env.NODE_ENV === 'test' ? 0 : 2000),
    DATA_WORKER_INTERVAL_MS: env.DATA_WORKER_INTERVAL_MS ?? (env.NODE_ENV === 'test' ? 0 : 1000),
  } satisfies Env & Record<string, unknown>;
}

/** Hosts that traffic to never leaves a machine, or a private network. */
const isLoopback = (host: string) => host === 'localhost' || host === '[::1]' || host.startsWith('127.');
const isPrivate = (host: string) => isLoopback(host) || !host.includes('.') || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || /\.(internal|local)$/.test(host);
/** Values from the example files, and the usual defaults of local servers. */
const PLACEHOLDER = /change[-_ ]?me|^(password|secret|postgres|minioadmin)$/i;

/** What may be right on a developer's machine and must stop a production (or staging) start. Names only. */
function productionProblems(config: Record<string, unknown>, env: z.output<typeof schema>) {
  const problems: string[] = [];
  // Administrative credentials belong to the migration job, never to the running API.
  for (const name of ['MIGRATION_DATABASE_URL', 'POSTGRES_SUPERUSER_PASSWORD', 'MIGRATOR_DB_PASSWORD', 'TEST_DATABASE_URL']) {
    if (config[name]) problems.push(`${name}: must not be set where the API runs`);
  }
  const secrets = {
    DATABASE_URL: decodeURIComponent(new URL(env.DATABASE_URL).password),
    STORAGE_ACCESS_KEY_ID: env.STORAGE_ACCESS_KEY_ID,
    STORAGE_SECRET_ACCESS_KEY: env.STORAGE_SECRET_ACCESS_KEY,
    EMAIL_PROVIDER_TOKEN: env.EMAIL_PROVIDER_TOKEN,
    SMS_PROVIDER_TOKEN: env.SMS_PROVIDER_TOKEN,
    SMS_INBOUND_SECRET: env.SMS_INBOUND_SECRET,
  };
  for (const [name, value] of Object.entries(secrets)) {
    if (value !== undefined && PLACEHOLDER.test(value)) problems.push(`${name}: replace the example or default value`);
  }
  if (env.COOKIE_SECURE === false && parseOrigins(env.WEB_ORIGIN).some((o) => !isLoopback(URL.parse(o)?.hostname ?? ''))) {
    problems.push('COOKIE_SECURE: cannot be false in production');
  }
  // Empty is a valid choice, but it has to be made.
  if (config.TRUST_PROXY === undefined) problems.push('TRUST_PROXY: set it in production, empty to trust no proxy');
  const plain = (url: string | undefined, allowed: (host: string) => boolean) => {
    const parsed = url ? URL.parse(url) : null;
    return parsed?.protocol === 'http:' && !allowed(parsed.hostname);
  };
  if (plain(env.STORAGE_ENDPOINT, isPrivate)) problems.push('STORAGE_ENDPOINT: use https outside a private network');
  for (const name of ['EMAIL_PROVIDER_URL', 'SMS_PROVIDER_URL'] as const) {
    if (plain(env[name], isLoopback)) problems.push(`${name}: use https`);
  }
  return problems;
}

export function parseOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}
