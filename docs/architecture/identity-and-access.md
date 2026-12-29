# Identity and access control

How SMsys decides who someone is and what they may do. The database side is in
[database conventions](database.md); setup and endpoints are in
[authentication](../development/authentication.md).

## Model

```
users ──< school_memberships >── schools
  │              │
  │              └──< school_role_assignments >── school_roles ──< school_role_permissions
  │
  ├──< platform_role_assignments >── platform_roles ──< platform_role_permissions
  ├──< sessions
  └──< audit_events
```

| Concept | Table | Notes |
| --- | --- | --- |
| User account | `users` | A sign-in for one person at one school (`schoolId`). Not a staff or student record; those are separate entities that may link to a user. Platform administrators, and people still registering a school, have no `schoolId`. |
| School membership | `school_memberships` | Connects a user to their school. Access needs `status = ACTIVE`. The database only allows one in the account's own school, so an account never has more than one. |
| Platform role | `platform_roles` | Platform-level; no `schoolId`. |
| School role | `school_roles` | Defined by one school; carries `schoolId`. |
| Permission | code, not a table | See below. Roles store permission keys. |

Account status is `ACTIVE`, `SUSPENDED` or `DEACTIVATED`; only `ACTIVE` accounts
can sign in or keep a session. An email address is verified when
`email_verified_at` is set. Emails are stored trimmed and lower-cased, and a
`CHECK` constraint enforces it, so the unique index is case-insensitive.

## One account, one school

An email address is unique within a school (and, separately, among accounts with no school). The same address at two
schools is two accounts with their own passwords, sessions, verification, lockouts and history, and nothing links
them. So every lookup by address names the school: `POST /auth/login` and `POST /auth/password/forgot` take the
school's slug, sent by `/<slug>/login`; without one they only find accounts that have no school. An applicant's
account becomes the school's account when they are appointed its administrator, and cannot then register another
school.

## Platform access versus school access

They are separate on purpose:

- Platform permissions come only from `platform_role_assignments`. School
  permissions come only from the roles assigned to a membership in that school.
- A permission key's prefix (`platform.` or `school.`) fixes its scope. When
  permissions are read, a key of the wrong scope is ignored, so a platform key
  on a school role grants nothing, and the reverse.
- A school administrator is not a platform administrator, and a platform
  administrator has **no** access to a school without a membership there.
  Support access to schools, if wanted, needs its own explicit design.

## Roles and permissions

Permissions are defined by the application in code and registered in a
`PermissionCatalog` (`src/access/permission-catalog.ts`). Roles are data:
schools can create their own roles and choose which catalog permissions each
holds. Keys look like `scope.resource.action`, for example `school.members.read`.

The catalog at this stage:

| Permission | Allows |
| --- | --- |
| `platform.roles.read` | `GET /platform/roles` |
| `school.roles.read` | `GET /schools/:schoolId/roles` |
| `school.members.read` | `GET /schools/:schoolId/members` |

### Adding permissions in a new module

1. Create `<module>.permissions.ts` and call `definePermissions`:

   ```ts
   export const StudentPermissions = definePermissions({
     READ: { key: 'school.students.read', description: 'View students' },
   });
   ```

2. Add `export * from '../../students/students.permissions.js';` to
   `src/access/permissions/index.ts`.
3. Declare it on each route:

   ```ts
   @RequireSchoolPermission(StudentPermissions.READ)
   @Get('schools/:schoolId/students')
   list(@CurrentSchool() school: SchoolContext) {
     return this.students.list(school);
   }
   ```

No other change is needed: the guards, the access summary and the role tables
all work from the catalog. Granting the permission to a role is data.

## Request pipeline

Four global guards run in this order (`app.module.ts`):

1. **`SessionAuthGuard`**: denies any route that declares no requirement, then
   resolves the session cookie to a user.
2. **`CsrfGuard`**: for unsafe methods, checks the origin and the CSRF token.
3. **`SchoolContextGuard`**: for school routes, builds the `SchoolContext`.
4. **`PermissionGuard`**: checks the permission through `AuthorizationService`.

Every route declares exactly one of `@Public()`, `@Authenticated()`,
`@RequirePlatformPermission(key)` or `@RequireSchoolPermission(key)`. **A route
with none is denied (403)**, so forgetting fails closed. Decisions are made only
in `AuthorizationService`; controllers never test roles.

## School context and tenant isolation

School routes put the school in the path: `/schools/:schoolId/...`.
`SchoolContextGuard` looks up the signed-in user's membership for that school
and requires it to be `ACTIVE`. Anything else, including a malformed ID, a
school that does not exist and a school the user is not in, gives the same
`404`, so IDs cannot be probed. The result is a `SchoolContext` object, which
only the guard can produce (`SchoolContext.fromVerifiedMembership`).

Rules for school-scoped code:

- Take a `SchoolContext` parameter and put `where: { schoolId: school.schoolId }`
  in every query. See `AccessQueries` for the pattern.
- Never read a school ID from the body, query string or headers. The one in the
  path is only an input to the guard.
- Create child records with `school.schoolId`, and give each a composite foreign
  key `(schoolId, parentId)` to its parent where the parent is school-owned.
  `school_role_assignments` does this: the database refuses a role from one
  school on a membership of another.
- Return an explicit `select`, never a whole user row.

The query filter is a convention that code review and tests must hold. Database
row-level security would add a second layer and is a candidate for a later
stage.

## Sessions

Server-side, in the `sessions` table.

- The cookie holds 32 random bytes (base64url). The database stores only its
  SHA-256, so a database leak does not yield usable cookies.
- Cookie: `HttpOnly`, `SameSite=Lax`, `Path=/`, no `Domain`, and no expiry
  (a browser-session cookie). With `COOKIE_SECURE` it is also `Secure` and named
  `__Host-sid`, which browsers will not let a sibling subdomain overwrite.
  Nothing is kept in `localStorage` or `sessionStorage`.
- Lifetime: idle timeout 120 minutes and absolute limit 12 hours by default,
  both enforced on the server.
- Login always creates a new session and ends the one the browser presented,
  so an identifier cannot be carried across a login (session fixation). A
  cookie value supplied by a client is never adopted.
- Sessions are revoked on logout and when an account leaves `ACTIVE`
  (`UsersService.setStatus`, in the same transaction as the change). A session
  of an inactive account is also refused when used.
- Sessions that ended are kept for 7 days for investigation, then deleted by an
  hourly job (`AuthMaintenance`): those whose `expires_at` or `revoked_at` is
  more than 7 days in the past. The job never touches a session that could
  still authenticate, and expiry is enforced when a session is used, not by the
  job.

### CSRF

Cookie sessions need CSRF protection. Unsafe requests (anything but `GET`,
`HEAD`, `OPTIONS`) must send an `Origin` header that is in `WEB_ORIGIN`. Once
signed in they must also send `X-CSRF-Token`, the value returned by login and
`GET /auth/me`. The token is derived from the session secret, so it is bound to
one session and needs no storage. `SameSite=Lax` is a further layer.

## Authentication

- Passwords: Argon2id (19 MiB, 2 passes, 1 lane, 16-byte salt, 32-byte hash)
  from Node's built-in `crypto.argon2`, salted per password. Hashes are
  upgraded at login when the parameters are raised.
- Storage format: the standard PHC string,
  `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`, with salt and hash in standard
  Base64 without padding (`+` and `/`). Hashes from libargon2 and other
  standard implementations verify here, and the reverse
  (`password.service.spec.ts` tests both against libargon2 vectors and the
  `hash-wasm` reference build). A stored value that is not a usable Argon2id
  hash, including parameters Node rejects, is simply a failed login, never an
  error.
- **NFKC normalisation (deliberate).** Passwords are Unicode-normalised (NFKC)
  before hashing, as NIST SP 800-63B allows, so the same password typed on
  different devices (for example `é` as one character or as `e` plus an accent)
  works the same way. ASCII passwords are unchanged. Interoperability
  consequence: a standard library that hashes the raw bytes of a password
  containing characters that NFKC changes (decomposed accents, ligatures such
  as `ﬁ`, full-width letters) produces a hash this application will not verify,
  and this application's hash of such a password verifies elsewhere only if that
  system normalises too. Importing hashes from another system therefore needs a
  raw-bytes fallback in `verify` for those passwords. None exist today. Do not
  remove the normalisation later without a migration plan: it would break
  stored hashes of affected passwords.
- Every login failure returns `401 Invalid email or password`: unknown email,
  wrong password, locked, suspended or deactivated. Unknown emails still run a
  full hash comparison so timing does not tell them apart. The real reason goes
  to the audit log.
- Brute force protection, in three independent layers. All count failures;
  a successful sign-in never consumes an allowance.
  1. Per client address: 30 failed sign-ins per minute, then `429` with
     `Retry-After` until the minute ends. In memory (per API process).
  2. Per account and client address: 5 failures within 15 minutes block that
     pair. The account's owner, signing in from another address, is unaffected,
     so one attacker cannot lock the owner out. A success from an address
     clears that address's failures.
  3. Per account, across addresses: 30 failures within 15 minutes pace the
     account to one attempt every 30 seconds, until the count falls (a delay,
     not a lockout).
  Layers 2 and 3 are kept in PostgreSQL (`login_failures`). An attempt is
  recorded *before* its password is checked, under a per-account advisory lock,
  and removed again on success, so parallel requests cannot exceed the limits.
  Refused attempts are not recorded, so hammering a block never extends it.
  Blocked and unknown accounts answer exactly like a wrong password
  (`401 Invalid email or password`), so nothing reveals the state. The address is
  the one obtained through the proxy trust model in
  [deployment security](../development/deployment-security.md); IPv6 clients
  are tracked by their /64.

## Audit log

`audit_events` is append-only: the application role has `SELECT` and `INSERT`
only. Events: `LOGIN_SUCCEEDED`, `LOGIN_FAILED` (with a reason), `LOGOUT`,
`ACCOUNT_STATUS_CHANGED`, `SESSIONS_REVOKED` and `LOGIN_ATTEMPTS_SUPPRESSED`.
Every failed attempt whose password was checked is recorded. Attempts that were
refused without being checked (an address over its limit, a blocked pair, a
paced account) are free for an attacker to repeat, so the first of each kind per
minute is recorded in full and the rest are counted into one
`LOGIN_ATTEMPTS_SUPPRESSED` event with a `count` and the window. Nothing is
dropped silently; the counts are held in memory until the minute ends, so a crash
can lose at most one minute's. Entries hold the account ID,
the client address and user agent, but never passwords, tokens or the email
that was typed. Audit rows reference users with `ON DELETE RESTRICT`, so users
with history cannot be hard-deleted.

## Privileges

All new tables are created by `smsys_migrator`, so `smsys_runtime` gets
`SELECT/INSERT/UPDATE/DELETE` through default privileges. `audit_events` revokes
`UPDATE` and `DELETE` in its migration, and `login_failures` revokes `UPDATE`
(rows are only added, counted and deleted). `_prisma_migrations` stays
inaccessible. The cleanup job deletes from `sessions` and `login_failures`
using only the privileges the runtime role already has.

## Members and roles

A school administrator (`school.members.manage`) invites people by name, email and one role. The invitation is a
one-time link (14 days, only its hash stored), shown once for the administrator to pass on: nothing is emailed.
The invitee creates an account for this school, or accepts while signed in to this school's account with that address.

| Role | For |
| --- | --- |
| `school_admin` | every school permission, including managing members |
| `teacher` | attendance and score entry, limited to their teaching assignments |
| `registrar` | students, guardians, documents, enrolment and progression |
| `bursar` | fee configuration, charges, payments, reversals and fee reports; the procurement catalogue and all requests |
| `staff` | raising [procurement](procurement.md) requests and following their own |
| `approver` | reviewing, approving and rejecting other people's procurement requests |

The roles are fixed (`schools/standard-roles.ts`); there is no custom role editor. A member may hold several. Their
access can be suspended, removed or restored; it takes effect on their next request, and records that name them
are unchanged. Nobody can change their own access or the primary administrator's, so a school always keeps one
administrator. Changes are recorded as `SCHOOL_MEMBERSHIP_CHANGED`.

Invitation links are handed over by a person, so taking one up does not verify the address: school access waits
until the account is verified. The primary administrator designation moves only by an offer the recipient accepts.
See [accounts](../development/accounts.md). There is no self-service role request and no custom role editor.

`teacher`, `registrar` and `bursar` can also raise procurement requests.

A release that adds permissions must also add them, by migration, to existing `school_admin` roles; the other
fixed roles are brought up to date the next time they are handed out. Procurement added its permissions to the
existing `teacher`, `registrar` and `bursar` roles too, so that nobody has to have their role handed out again.
