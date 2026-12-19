/**
 * The state of the background queues and database connections, for a scheduled monitor.
 *
 *   pnpm ops:status
 *
 * Prints counts only (no names, addresses or contents) as JSON, and exits 1 when something needs a person.
 * Uses DATABASE_URL; the runtime role is enough.
 */
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import pg from 'pg';

/** Name, what it counts, and the most that is still normal. */
export const CHECKS = [
  { name: 'notificationEventsOverdue', limit: 0, sql: `SELECT count(*)::int AS n FROM notification_events WHERE status = 'PENDING' AND next_attempt_at < now() - interval '10 minutes'` },
  { name: 'deliveriesOverdue', limit: 0, sql: `SELECT count(*)::int AS n FROM notification_deliveries WHERE status IN ('PENDING', 'RETRY_SCHEDULED') AND next_attempt_at < now() - interval '15 minutes'` },
  { name: 'deliveriesFailedLastDay', limit: 20, sql: `SELECT count(*)::int AS n FROM notification_deliveries WHERE status = 'FAILED' AND updated_at > now() - interval '1 day'` },
  { name: 'importsStuck', limit: 0, sql: `SELECT count(*)::int AS n FROM import_jobs WHERE status IN ('VALIDATING', 'APPROVED', 'PROCESSING') AND updated_at < now() - interval '30 minutes'` },
  { name: 'exportsStuck', limit: 0, sql: `SELECT count(*)::int AS n FROM export_jobs WHERE status IN ('QUEUED', 'PROCESSING') AND requested_at < now() - interval '30 minutes'` },
  { name: 'jobsFailedLastDay', limit: 0, sql: `SELECT ((SELECT count(*) FROM import_jobs WHERE status = 'FAILED' AND updated_at > now() - interval '1 day') + (SELECT count(*) FROM export_jobs WHERE status = 'FAILED' AND requested_at > now() - interval '1 day'))::int AS n` },
  { name: 'failedSignInsLastHour', limit: 200, sql: `SELECT count(*)::int AS n FROM audit_events WHERE type = 'LOGIN_FAILED' AND occurred_at > now() - interval '1 hour'` },
  { name: 'refusedSignInBurstsLastHour', limit: 0, sql: `SELECT count(*)::int AS n FROM audit_events WHERE type = 'LOGIN_ATTEMPTS_SUPPRESSED' AND occurred_at > now() - interval '1 hour'` },
  { name: 'databaseConnectionsPercent', limit: 80, sql: `SELECT (100 * count(*) / current_setting('max_connections')::int)::int AS n FROM pg_stat_activity` },
] as const;

export async function status(databaseUrl: string) {
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const values: Record<string, number> = {};
    const alerts: string[] = [];
    for (const check of CHECKS) {
      const { rows } = await client.query<{ n: number }>(check.sql);
      values[check.name] = rows[0].n;
      if (rows[0].n > check.limit) alerts.push(check.name);
    }
    return { values, alerts };
  } finally {
    await client.end();
  }
}

async function main() {
  const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
  const url = process.env.DATABASE_URL ?? fromFile.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const result = await status(url);
  console.log(JSON.stringify(result));
  process.exitCode = result.alerts.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    // The error can hold connection details.
    console.error('The status check could not reach the database');
    process.exitCode = 2;
  });
}
