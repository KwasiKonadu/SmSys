# Security and audit coverage (Stage 15 review)

A review by the developer with automated tests, not an independent penetration test.

## Controls and where they are tested

| Control | Test |
| --- | --- |
| Every route declares its access; undeclared routes are refused | `tenant-isolation`, `access` |
| No cross-school access; signed-out requests reach only the listed public routes | `tenant-isolation` |
| Password hashing, session expiry and revocation, lockouts, CSRF and Origin, forwarded headers | `auth`, `login-protection`, `session-rules` |
| Role changes, suspension and removal apply on the next request | `foundation`, browser `members` |
| Unverified members are kept out; verification grants nothing | `account-lifecycle` |
| Reset and verification links: hashed, single use, expiring, no enumeration, nothing in logs | `account-lifecycle` |
| Only the primary administrator or platform can move the designation | `admin-transfer` |
| Private documents, exports and reports check permission and teaching scope; files verified by digest | module suites |
| SMS webhook secret compared in constant time and rate limited | `notifications` |
| The API refuses administrative database roles and unsafe production settings | `startup-safety`, `env.validation` |

## Found under load and corrected

A simultaneous burst of sign-ins for one account made every request wait on that account's database lock while
holding a pooled connection; about half failed with a server error. No password was accepted and the limits held,
but it was a cheap way to degrade the API. Attempts for one account now queue in the process
(`login-protection`: "holds one connection, not the whole pool"). The per-address limit still counts failures as
they complete, so a single burst can pass it before the first is counted; the per-account limits do not have that
gap. Put a rate limit on `/api/auth/` at the ingress.

## Audit coverage

Events are written in the same transaction as the change unless noted. The runtime role cannot update or delete
`audit_events`. Metadata holds identifiers, names of records and before/after values needed to understand the
change; never passwords, tokens, storage keys or file contents.

| Area | Events |
| --- | --- |
| Accounts | created, sign-in success and failure, sign-out, sessions revoked, status changed, reset requested and completed, verification requested and done, address changed (masked), platform administrator bootstrapped |
| Schools | registration steps, approval and rejection, lifecycle including suspension and reactivation |
| Access | invitations, joining, roles, suspension, removal, recovery invitation, administrator transfer (all outcomes) |
| Configuration, staff, students | profile, years, periods, structure, subjects, staff, teaching, students, guardians, enrollment, progression |
| Fees | configuration, assignment, payment (and what it replaces), receipt, reversal, export |
| Attendance | register created, marked (with old and new marks), submitted, corrected, reopened |
| Examinations | configuration, scores entered (old and new value of every changed score), calculation, review, approval, finalization, correction |
| Notifications, data | configuration, templates, rules, preferences, retries, imports, exports and downloads, sensitive report views |
| Documents | upload, change, removal, **download** (student, staff and registration) |

Corrected in this stage: document downloads, platform administrator bootstrap, previous values of changed exam
scores, and statuses set by import were not recorded.

Not recorded: ordinary reads; photographs and school logos being shown; individual rows of an import beyond the
records' own events (the import's rows are kept until retention removes their contents). Document download events
are written after the file is read and before it is sent; they are not in a transaction.

## Accepted limitations

- Sign-up tells a visitor that an address already has an account. Changing address does the same to a signed-in user
  who knows their password. Hiding it needs an email-first sign-up.
- Per-address limits are in each API process's memory.
- No multi-factor authentication, including for platform administrators.
- Account email is sent once, from the process that took the request. If it fails, the person asks again.
- Platform staff can move a school's administration (with the recipient's acceptance). That is deliberate, and
  only as trustworthy as the identity check they make first.
