# Operations

Nothing here has been exercised against real production infrastructure.

## Build and start

```sh
pnpm install --frozen-lockfile
API_URL=http://api.internal:4000 pnpm build     # API_URL is fixed into the web build
pnpm db:deploy                                  # as the migrator, before the new API starts
pnpm --filter api start:prod                    # NODE_ENV=production and the variables below
WEB_HOST=10.0.0.5 pnpm --filter web start
```

The API refuses to start with invalid configuration and names the variable, never its value. In production set at
least `NODE_ENV=production`, `DATABASE_URL` (the `smsys_app` role), `WEB_ORIGIN` (the public HTTPS origin),
`STORAGE_*` (a private bucket with its own key, not the development one), `HOST`, `TRUST_PROXY` and leave
`COOKIE_SECURE` unset. Every variable is listed in `apps/api/.env.example`; provider settings for email, SMS and
push are in [notifications](notifications.md), and delivery stays off until they are set. Migration credentials
(`MIGRATION_DATABASE_URL`) belong only to the job that migrates.

## Environments

| | Database | Storage | `NODE_ENV` | External email, SMS, push |
| --- | --- | --- | --- | --- |
| Development | local container, `smsys` | local bucket | `development` | off |
| Test | throwaway databases and buckets created by each run | same server | `test` | stand-ins only |
| Staging | its own server or cluster | its own private bucket | `production` | off until tested, then test recipients only |
| Production | its own | its own | `production` | on after staging proves them |

No environment shares a secret, database or bucket with another. No real personal data in staging.

## Secrets

| Secret | Held by | Generate |
| --- | --- | --- |
| `smsys_app` password (in `DATABASE_URL`) | API | `openssl rand -hex 24` |
| `smsys_migrator` password (in `MIGRATION_DATABASE_URL`) | migration job only | same |
| PostgreSQL superuser | people administering the server only | same |
| `STORAGE_ACCESS_KEY_ID` / `SECRET` | API | the storage provider, scoped to one bucket |
| `NOTIFICATION_ENCRYPTION_KEY` | API | `openssl rand -base64 32` (losing it voids push subscriptions) |
| `SMS_INBOUND_SECRET` | API and SMS gateway | `openssl rand -hex 32` |
| Provider tokens, VAPID keys | API | the provider; `npx web-push generate-vapid-keys` |

Keep them in the host's secret store, injected as environment variables; never in images, the repository, the web
bundle or command lines. Back up the secret store separately from the database.

**Development credentials must be treated as exposed.** The local values were visible during development
(terminals, tool output, files on a developer's machine). Use none of them in staging or production, and rotate the
local ones with the procedure below.

## Deployment sequence

1. Provision: PostgreSQL 18 and a private network; a private, versioned bucket; hosts for web and API; DNS and a
   TLS certificate for the web origin only. The API, database and storage have no public address.
2. Create roles (`infrastructure/postgres/init`), then secrets, then the bucket.
3. Configure the ingress: redirect HTTP to HTTPS, set `X-Forwarded-For`, body limit 6 MB, rate limits
   ([deployment security](deployment-security.md)).
4. Build once; promote the same build from staging to production.
5. Stop the API, back up, `pnpm db:deploy` as the migrator, start the API, start the web app.
6. `GET /health/ready`; `pnpm verify:deployment --ingress ... --api ... --web ... --storage ...` from outside;
   `pnpm --filter api bootstrap:platform-admin` once.
7. Sign in, send a password reset to yourself, and run the acceptance checks below.

Staging acceptance: register and approve a school; invite its administrator; verify by email; set up; invite a
teacher; record attendance, a fee payment and a mark; upload and download a document; export; reset a password;
transfer the administrator; suspend and reactivate; restore last night's backup into a scratch environment.

## Before the first real school

- [ ] New secrets for every role and key; nothing reused from development.
- [ ] A real email provider, tested: without it nobody new can verify, and nobody can reset a password.
- [ ] TLS at the ingress; the network rules and `TRUST_PROXY`; `pnpm verify:deployment` passes from outside.
- [ ] Ingress body limit of 6 MB, and rate limits on sign-in, sign-up, password and public endpoints.
- [ ] Private bucket, versioning on, public access blocked.
- [ ] Automated, encrypted backups of database and bucket, and a restore rehearsed on the real infrastructure.
- [ ] Logs collected; the alerts below wired to someone who will act.
- [ ] Platform administrator bootstrapped.
- [ ] An independent security review, and the privacy and data-protection obligations for pupils' data settled.

## Health, logs and shutdown

`GET /health` says the process is up; `GET /health/ready` that database and storage answer. Logs go to standard
output; worker failures are warnings naming the error type. On `SIGTERM` the API stops the background workers after
their current round and closes the database pool. A killed process loses nothing: import batches roll back whole and
are retaken, and a delivery claimed by a dead worker is taken again when its claim expires. A provider may then see
one message twice.

## Migrations and rollback

Migrations run only as `smsys_migrator`; the runtime role cannot change the schema or read migration history.
There are no down migrations. To roll back a release: restore the backup taken before it, then start the previous
build. Data written after the backup is lost, so take the backup immediately before migrating, with the API stopped.

## Backup and recovery

Nothing schedules backups yet: that is part of provisioning. Intended policy, to be agreed with the school:

| What | How often | Kept | Loss at worst |
| --- | --- | --- | --- |
| Database full dump (or provider snapshots) | nightly | 35 days, plus monthly for a year | 24 h |
| Database write-ahead log / point-in-time recovery | continuous | 7 days | minutes (needs a provider or `pg_basebackup` + WAL archiving) |
| Bucket, including old versions | versioning on; replicated daily to another account or region | as long as the database copies | 24 h |

Backups hold pupils' data: encrypt them, restrict who can read them, and keep a copy the application's credentials
cannot delete.

```sh
pg_dump -U postgres -Fc -f smsys.dump smsys                 # schema, data, grants and triggers
pg_restore -U postgres --create --exit-on-error -d postgres smsys.dump   # onto a cluster that has the roles
pnpm db:roles                                               # roles and passwords are cluster-wide, not in the dump
pnpm db:deploy                                              # reports that nothing is pending
pnpm --filter api storage:verify -- --deep --orphans        # files against the restored records
```

`storage:verify` only reads. For each result:

- `MISSING`: restore that object (or its earlier version) from the bucket copy. If it is gone, ask for the
  document to be uploaded again; downloads of it say the file is missing.
- `ALTERED`: restore the earlier version; the application refuses to serve bytes that do not match.
- `UNREFERENCED`: expected after restoring the database to a time before the bucket. Keep them until sure; keys
  are never reused, so they do no harm.

Restore order: bucket first or at a time **later** than the database, so records never point at files not yet
there. A database backup alone is not recovery, and a school's export package is not a backup.

## Monitoring

| Watch | Source | Alert when | Then |
| --- | --- | --- | --- |
| API up, ready | `/health`, `/health/ready` every minute | 3 failures | readiness names database or storage; check that service |
| Web up | `GET /login` | 3 failures | restart; check `API_URL` |
| Error rate, latency | ingress logs | 5xx over 1% or p95 over 2 s for 5 minutes | API logs name the error type |
| Queues, jobs, connections, sign-in abuse | `pnpm ops:status` every 5 minutes (exit 1) | any name in `alerts` | below |
| Disk, memory, database storage | host or provider | 80% | grow or prune |
| Backups | the backup job | no new backup in 26 h, or restore test failed | fix before anything else |
| Migration | the deploy job | non-zero exit | do not start the new build; see rollback |
| Email provider | `deliveriesFailedLastDay`; API warnings "not accepted by the provider" | any sustained | check provider status and credentials |

`ops:status` alerts: `notificationEventsOverdue`, `deliveriesOverdue`, `importsStuck`, `exportsStuck` mean a worker
is not running (restart the API and read its warnings). `jobsFailedLastDay`: the job's page shows why.
`failedSignInsLastHour`, `refusedSignInBurstsLastHour`: look at `audit_events` addresses; block at the ingress.
`databaseConnectionsPercent`: fewer API instances or a pooler. Output is counts only.

## Incident response

1. Contain: suspend the account or school, block the address at the ingress, or stop the API.
2. Preserve: snapshot the database and logs before changing anything.
3. Rotate every credential that could have been read (below), and end sessions (`UPDATE sessions SET revoked_at =
   now(), revocation_reason = 'ADMIN' WHERE revoked_at IS NULL`).
4. Establish what was accessed from `audit_events` and ingress logs; tell affected schools and meet legal
   notification duties.
5. Write down what happened and what changes. See also [a compromised account](accounts.md#a-compromised-account).

## Rotating database credentials

For each of the superuser, `smsys_app`, `smsys_migrator` and `smsys_test`:

1. Generate a new value (`openssl rand -hex 24`) into `infrastructure/.env`; do not put it on a command line.
2. Run `pnpm db:roles`.
3. Put the same value into the matching connection string (`apps/api/.env`, `.env.migrate`, `.env.test`, or the
   secret store).
4. Restart the processes that use it. Sessions already open keep working; new connections need the new password.
5. Check `GET /health/ready`, `pnpm --filter api exec prisma migrate status`, and that the old value is refused.

With no gap: create a second login in `smsys_app` (`CREATE ROLE ... LOGIN IN ROLE smsys_app`), move the API to it,
then change or drop the old one. This behaviour was rehearsed with a throwaway login.

Storage keys: create a second key with the same bucket policy, switch `STORAGE_*`, restart, delete the old key.

## Limits and what is not built

- Rate limits and the login address counter are per API process.
- Reports and ordinary exports are built in memory up to `EXPORT_MAX_ROWS`.
- Measured with one user up to 10,000 students and 1.2 million attendance entries
  ([figures](../architecture/reporting.md#performance)); whole-year attendance by class takes about 7 s there.
- Concurrent load was measured once, on a laptop (8 CPUs shared with other work), one school of 3,000 students,
  eight read routes: one request at a time p50 under 40 ms; 10 at once about 300 requests/s, p95 under 180 ms;
  50 at once about 200 requests/s, p95 under 650 ms, no errors. A whole-school export finished in 3 s while 10
  readers and 8 sign-ins ran (p50 about 0.2 s). Importing 3,000 students took 14 s to preview and 83 s to apply.
  The API peaked at 370 MiB and used its whole database pool (10 connections): the pool is the first limit to
  meet. These are not production capacity figures; measure on the real hosts.
- A whole-school package is limited by `EXPORT_MAX_BYTES` (100 MiB; the 10,000-student measurement used 70 MiB
  with little free text) and `EXPORT_PACKAGE_MAX_ROWS` per table. A large school with documents and photographs
  will need the byte limit raised.
- No real email, SMS or push provider has been used.
- No custom roles, multi-factor authentication or screen for suspending an account platform-wide.
- No restore of export packages, offline use, portals, accounting, payroll, timetabling or inventory.
