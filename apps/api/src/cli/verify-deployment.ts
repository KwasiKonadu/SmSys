/**
 * Checks, from the outside, that a deployment's proxy trust model and public surface are safe.
 *
 *   pnpm verify:deployment --ingress https://school.example \
 *       --web http://web.internal:3000 --api http://api.internal:4000 \
 *       --storage https://objects.example/smsys-documents
 *
 * Run it from a machine that is NOT part of the trusted network path (not the
 * ingress, Next.js or API hosts): "direct access" checks only mean something
 * from where an attacker would stand. See docs/development/deployment-security.md.
 *
 * It sends failed sign-ins for an account that does not exist, so it writes no
 * user data, but it uses up this machine's per-address failure allowance for a
 * minute and adds `LOGIN_FAILED` audit events.
 */
import { pathToFileURL } from 'node:url';

export interface Options {
  /** Public entry point: the ingress in front of Next.js. */
  ingress: string;
  /** Next.js reached directly, bypassing the ingress. Optional. */
  web?: string;
  /** The API reached directly. Optional. */
  api?: string;
  /** Origin header to send; must be in the API's WEB_ORIGIN. Defaults to the ingress's own origin. */
  origin?: string;
  /** Path of the login route as served at `ingress`. */
  loginPath?: string;
  /** The API's failed-attempts-per-minute limit (LOGIN_FAILURES_PER_MINUTE). */
  limit?: number;
  /** The document bucket's URL, which must refuse an anonymous listing. Optional. */
  storage?: string;
  /** How long to wait for a connection before calling it unreachable. */
  timeoutMs?: number;
}

export type Status = 'pass' | 'fail' | 'skipped';
export interface Result {
  name: string;
  status: Status;
  detail: string;
}

/** Addresses from the documentation range 198.51.100.0/24 (RFC 5737). */
export const FORGED_RANGE = '198.51.100.';

async function reachable(url: string, path: string, timeoutMs: number) {
  try {
    const response = await fetch(new URL(path, url), { signal: AbortSignal.timeout(timeoutMs) });
    return `answered HTTP ${response.status}`;
  } catch {
    return null; // refused, timed out or unroutable
  }
}

export async function runChecks(options: Options): Promise<Result[]> {
  const loginPath = options.loginPath ?? '/api/auth/login';
  const limit = options.limit ?? 30;
  const timeoutMs = options.timeoutMs ?? 5000;
  const results: Result[] = [];

  // 1. Forged forwarded addresses through the full path must not buy a new identity.
  const origin = options.origin ?? new URL(options.ingress).origin;
  const statuses: number[] = [];
  for (let i = 0; i < limit + 5; i++) {
    const forged = `${FORGED_RANGE}${(i % 250) + 1}`;
    try {
      const response = await fetch(new URL(loginPath, options.ingress), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin,
          'x-forwarded-for': forged,
          'x-real-ip': forged,
          forwarded: `for=${forged}`,
        },
        body: JSON.stringify({ email: 'deployment-check@invalid.example', password: 'not-a-password' }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      statuses.push(response.status);
    } catch {
      statuses.push(0);
    }
  }
  const limited = statuses.filter((s) => s === 429).length;
  const rejected = statuses.filter((s) => s === 401).length;
  const unexpected = statuses.length - limited - rejected;
  results.push(
    limited > 0 && unexpected === 0
      ? {
          name: 'forged forwarded addresses through the ingress',
          status: 'pass',
          detail: `${statuses.length} attempts, each with a different forged address: ${rejected} answered 401, then ${limited} answered 429. The limiter saw one client.`,
        }
      : {
          name: 'forged forwarded addresses through the ingress',
          status: 'fail',
          detail:
            unexpected > 0
              ? `inconclusive: ${unexpected} of ${statuses.length} responses were neither 401 nor 429 (statuses: ${[...new Set(statuses)].join(', ')}). Check --ingress, --loginPath and the ingress/Origin configuration.`
              : `FORGED ADDRESSES ARE BELIEVED: ${statuses.length} attempts, each from a different forged address, were never limited. Clients can choose their own rate-limit identity and audit address.`,
        },
  );

  // 2. Nothing but the trusted path may reach the API or Next.js.
  for (const [label, url, path] of [
    ['direct access to the API', options.api, '/health'],
    ['direct access to Next.js, bypassing the ingress', options.web, '/'],
  ] as const) {
    if (!url) {
      results.push({ name: label, status: 'skipped', detail: 'not given' });
      continue;
    }
    const answer = await reachable(url, path, timeoutMs);
    results.push(
      answer
        ? { name: label, status: 'fail', detail: `${url} ${answer} from this machine. It must accept connections only from its trusted peer.` }
        : { name: label, status: 'pass', detail: `${url} did not answer from this machine.` },
    );
  }

  return results;
}

const isLoopback = (url: string) => /^(localhost|\[::1\]|127\..*)$/.test(new URL(url).hostname);

/** What the public entry point exposes: transport, headers, anonymous access, health output and the bucket. */
export async function runExposureChecks(options: Options): Promise<Result[]> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const loginPath = options.loginPath ?? '/api/auth/login';
  const apiPrefix = loginPath.replace(/\/auth\/login$/, '').replace(/^\/nowhere$/, '');
  const results: Result[] = [];
  const add = (name: string, ok: boolean, passed: string, failed: string) => results.push({ name, status: ok ? 'pass' : 'fail', detail: ok ? passed : failed });
  const call = async (base: string, path: string, init: RequestInit = {}) => {
    try {
      return await fetch(new URL(path, base), { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      return null;
    }
  };

  const https = new URL(options.ingress).protocol === 'https:';
  if (!https && isLoopback(options.ingress)) results.push({ name: 'HTTPS', status: 'skipped', detail: 'a loopback address' });
  else add('HTTPS', https, 'The ingress is addressed over HTTPS.', 'The ingress is plain HTTP: sessions and passwords would cross the network readable.');

  const page = await call(options.ingress, '/login');
  const header = (name: string) => page?.headers.get(name) ?? '';
  const missing = [
    header('x-content-type-options') !== 'nosniff' && 'X-Content-Type-Options',
    header('x-frame-options') === '' && !header('content-security-policy').includes('frame-ancestors') && 'frame protection',
    https && !header('strict-transport-security').includes('max-age=') && 'Strict-Transport-Security',
  ].filter(Boolean);
  add('security headers', !!page && missing.length === 0, 'Present on the sign-in page.', page ? `Missing: ${missing.join(', ')}.` : 'The sign-in page did not answer.');

  const anonymous = await call(options.ingress, `${apiPrefix}/auth/me`);
  add('anonymous access to private data', anonymous?.status === 401, 'Refused with 401.', `Expected 401, got ${anonymous?.status ?? 'no answer'}.`);

  const foreign = await call(options.ingress, loginPath, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://attacker.invalid' },
    body: JSON.stringify({ email: 'deployment-check@invalid.example', password: 'not-a-password' }),
  });
  add('cross-origin requests', foreign?.status === 403, 'Refused with 403.', `A request from another origin got ${foreign?.status ?? 'no answer'} instead of 403. Check WEB_ORIGIN.`);

  const ready = await call(options.ingress, `${apiPrefix}/health/ready`);
  const body = ((await ready?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const onlyStates = Object.keys(body).every((k) => k === 'status' || k === 'checks') && Object.values((body.checks ?? {}) as object).every((v) => v === 'up' || v === 'down');
  add('readiness', ready?.status === 200 && onlyStates, 'Ready, and reports nothing but up or down.', `Status ${ready?.status ?? 'no answer'}${onlyStates ? '' : ', with more than up/down states in the body'}.`);

  if (!options.storage) results.push({ name: 'anonymous access to document storage', status: 'skipped', detail: 'not given' });
  else {
    const listing = await call(options.storage, '');
    add('anonymous access to document storage', !listing || [401, 403, 404].includes(listing.status), 'Refused.', `The bucket answered an anonymous request with ${listing?.status}. It must not be public.`);
  }
  return results;
}

export const AUDIT_CHECK_SQL = `SELECT count(*) FROM audit_events
WHERE metadata->>'ip' LIKE '${FORGED_RANGE}%' AND occurred_at > now() - interval '1 hour';  -- must be 0`;

function parseArgs(argv: string[]): Options {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith('--') || argv[i + 1] === undefined) {
      throw new Error(`Unexpected argument: ${argv[i]}`);
    }
    values.set(argv[i].slice(2), argv[i + 1]);
  }
  const ingress = values.get('ingress');
  if (!ingress) throw new Error('--ingress <url> is required');
  return {
    ingress,
    web: values.get('web'),
    api: values.get('api'),
    origin: values.get('origin'),
    loginPath: values.get('login-path'),
    storage: values.get('storage'),
    limit: values.has('limit') ? Number(values.get('limit')) : undefined,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  // The exposure checks go first: the sign-in flood that follows uses up this machine's allowance.
  const results = [...(await runExposureChecks(options)), ...(await runChecks(options))];
  for (const { name, status, detail } of results) {
    console.log(`${status.toUpperCase().padEnd(7)} ${name}\n        ${detail}`);
  }
  console.log(
    `\nAlso confirm in the database, as the migrator, that forged addresses did not reach the audit log:\n${AUDIT_CHECK_SQL}`,
  );
  process.exitCode = results.some((r) => r.status === 'fail') ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
