# Authentication and access: development guide

Design and rationale: [identity and access](../architecture/identity-and-access.md).

## Creating the first administrator

Schools register themselves through the web app (see
[school onboarding](school-onboarding.md)); platform administrators are created
from the command line.

`pnpm db:deploy` creates a super administrator when there is none. On a local development database it is
`superadmin@smsys.test` with the password `SuperAdmin-Local-2026!`. That password is in the source code, so it is
never used when `NODE_ENV=production` or the database is on another host: there, set `BOOTSTRAP_ADMIN_EMAIL` and
`BOOTSTRAP_ADMIN_PASSWORD` for the migration job, or nothing is created.

To create a named administrator instead (database running and migrated, `apps/api/.env.migrate` present):

```sh
pnpm admin:bootstrap --email you@example.com --name "Your Name"
```

You are asked for a password (12 to 128 characters), or set
`BOOTSTRAP_ADMIN_PASSWORD`. The command builds the API, uses the migrator's
credentials, creates the `platform_admin` role with every platform permission,
and is safe to repeat. An existing account keeps its password. Run it again
after an upgrade that adds platform permissions, so the role gains them.

## Endpoints

Bodies are JSON. State-changing requests must send an allowed `Origin`, and,
when signed in, `X-CSRF-Token`.

| Method and path | Access | Purpose |
| --- | --- | --- |
| `POST /auth/login` | public, protected against guessing | `{ email, password, school? }`; `school` is a school's slug, and without it only accounts with no school are found. Returns `{ user, csrfToken }` and sets the cookie. `400` invalid input, `401` any failure (including a blocked account or address pair), `403` bad origin, `429` this client address made too many failed attempts (`Retry-After` seconds). |
| `POST /auth/logout` | signed in | Ends the session. `204`. |
| `GET /auth/me` | signed in | `{ user, csrfToken }`. |
| `GET /auth/me/access` | signed in | Platform roles and permissions, and each active school membership with its roles and permissions. |
| `GET /platform/roles` | `platform.roles.read` | Platform roles. |
| `GET /schools/:schoolId/roles` | `school.roles.read` | The school's roles. |
| `GET /schools/:schoolId/members` | `school.members.read` | The school's members. |
| `GET /schools/:schoolId/overview` | `school.profile.read` | The school and its status. `403 SCHOOL_SUSPENDED` while suspended. |
| `GET /health`, `GET /health/ready` | public | Liveness, readiness. |

Password recovery, email verification, email change and administrator transfer are in
[accounts](accounts.md). A member who has not verified an address they are required to verify gets
`403 EMAIL_NOT_VERIFIED` from school routes.

Onboarding and platform endpoints are listed in [school onboarding](school-onboarding.md#endpoints).

Responses never contain password hashes. Unauthenticated: `401`. No permission:
`403`. School you do not belong to, or that does not exist: `404`.

## Environment

API, in `apps/api/.env` (see `.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `WEB_ORIGIN` | `http://localhost:3000` | Allowed origin(s) for state-changing requests. Must equal the browser's address, port included. |
| `COOKIE_SECURE` | `true` when `NODE_ENV=production`, else `false` | `Secure` cookie and `__Host-` name. Required for HTTPS. |
| `HOST` | `127.0.0.1` | Interface the API listens on. The default is not reachable from other machines. |
| `TRUST_PROXY` | empty (trust nobody) | Comma-separated IP addresses or CIDR ranges of the servers that connect *directly* to the API and may report the client address in `X-Forwarded-For`. Not a number of hops. |
| `SESSION_IDLE_MINUTES` | `120` | Inactivity limit. |
| `SESSION_ABSOLUTE_HOURS` | `12` | Maximum session age. |
| `LOGIN_FAILURES_PER_MINUTE` | `30` | Failed sign-ins per client address per minute. |
| `SIGNUPS_PER_HOUR` | `10` | New accounts per client address per hour (`POST /onboarding/accounts`). |
| `STORAGE_*` | required | Document storage; see [document storage](document-storage.md). |

Web, in `apps/web/.env.local` (see `.env.example`): `API_URL`, the API's address,
read by the Next.js server. Browser requests to `/api/*` are forwarded to it, so
the browser only ever talks to the web app and no CORS is needed.

### Binding, client addresses and `TRUST_PROXY`

By default the API listens on `127.0.0.1` only and believes no forwarded
headers, so local development needs no settings: every request appears to come
from one address (the Next.js server's), and a forged `X-Forwarded-For` does
nothing. `X-Real-IP` and `Forwarded` are never read.

Setting `HOST` or `TRUST_PROXY` for a real deployment is a security decision
with network requirements, not just configuration. Read
[deployment security](deployment-security.md) first. `TRUST_PROXY` is rejected at
startup unless it is a list of addresses or CIDR ranges; a hop count or `true`
is an error.

### Limits and lockout

| Rule | Value | Scope | Kept in |
| --- | --- | --- | --- |
| Failed sign-ins per address | 30 per minute (`LOGIN_FAILURES_PER_MINUTE`) | client address (IPv6: /64) | API memory |
| Block an address for an account | 5 failures in 15 minutes | account and address | PostgreSQL |
| Pace an account | 30 failures in 15 minutes, then one attempt per 30 s | account, all addresses | PostgreSQL |

Only failures count. A success clears the failures of that account and address.
Refused attempts are not counted again. Responses never say which rule applied
(except `429` for the address limit, which does not depend on any account).

Limitations:

- The per-address limit is in the API process's memory, so with *N* API
  instances the effective limit is up to *N* times higher. The account rules are
  in PostgreSQL and are exact across instances. To make the address limit exact
  as well, add the same kind of table (`address`, `occurred_at`, with an index)
  and count it in `LoginProtection.assertAddressAllowed`, as the account rules
  do. No Redis is needed at this scale.
- An owner who mistypes 5 times is blocked on that address until the oldest
  failure is 15 minutes old. The owner can use another network or wait.
- An attacker with many addresses can still make an account's sign-in slow (one
  attempt per 30 s) by keeping it above 30 failures, but cannot lock it out
  entirely, and a single address cannot affect the owner at all.
- Many users behind one network address share the 30 failures per minute, but
  only failures count, so ordinary sign-ins do not.

### Cleanup

`AuthMaintenance` runs an hour after start and then hourly in every API
instance (it is safe to run concurrently). It deletes sessions whose
`expires_at` or `revoked_at` is more than 7 days in the past (so a session that
was never explicitly ended is removed 7 days after it expires), and `login_failures` older than 30 minutes.

## Frontend

- `/<slug>/login`: a school's sign-in page, for its accounts only.
- `/login`: the sign-in page for platform administrators and applicants. After a lapsed session, sign-out or
  password change it passes a school user on to their school's page, remembered in the `school` cookie.
  It validates input, shows server errors, follows a
  same-site `?next=` path, and shows a notice for `?reason=expired`.
- `src/proxy.ts`: redirects visitors with no session cookie to `/login`. A
  convenience only.
- `src/app/(app)/layout.tsx`: asks the API for the session on each request and
  redirects to `/login?reason=expired` if it is invalid. Pages in `(app)` are
  protected. The API enforces access regardless of what the UI shows.
- `src/lib/server-api.ts`: server-side calls with the visitor's cookie.
- Onboarding and platform screens are described in [school onboarding](school-onboarding.md).

## Writing a protected endpoint

Declare a requirement on every route (a route without one returns 403), take the
context as a parameter, and filter by it:

```ts
@RequireSchoolPermission(StudentPermissions.READ)
@Get('schools/:schoolId/students')
list(@CurrentSchool() school: SchoolContext) {
  return this.students.list(school);   // where: { schoolId: school.schoolId }
}
```

Schemas for bodies use Zod with `@Body({ schema })`.

## Tests

`pnpm test:db` runs the integration tests against a real PostgreSQL database
(see [database setup](database.md#database-tests)). Files in `apps/api/test/`:

- `auth.db-spec.ts`: login, cookies, sessions, rotation, CSRF, revocation,
  stored data.
- `login-protection.db-spec.ts`: address limit, account/address blocking,
  account pacing, concurrency, which client address is believed, audit
  coalescing, cleanup, and the deployment verification tool.
- `authorization.db-spec.ts`: permissions, memberships, tenant isolation,
  platform versus school separation, default deny.
- `registration.db-spec.ts`, `review.db-spec.ts`, `school-lifecycle.db-spec.ts`:
  school onboarding (see [school onboarding](school-onboarding.md)).
- `database.db-spec.ts`: privileges, constraints, migrations.

Argon2 interoperability is tested without a database in
`src/auth/password.service.spec.ts` against libargon2 vectors
(`test/fixtures/argon2-reference-vectors.json`, regenerated with
`scripts/generate-argon2-vectors.py`) and the pinned `hash-wasm` package.

`test/support/test-app.ts` boots the real application as `smsys_app`, with
settings given in code, and provides fixtures. Tests use no mocks for
authentication, sessions or authorization.
