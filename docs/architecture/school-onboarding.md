# School onboarding and platform administration

How a school becomes a tenant, who may use it, and how the platform controls it.
The access machinery (sessions, permissions, tenant isolation) is described in
[identity and access](identity-and-access.md) and is reused unchanged.

## Two records, two lifecycles

A **registration** (`school_registrations`) is the application. A **school**
(`schools`) is the tenant. The school row is created only when a registration
is approved, so an unapproved school has no tenant, no members and no routes:
there is nothing to enforce, and nothing that could leak.

```
Registration:  DRAFT → SUBMITTED → IN_REVIEW → APPROVED
                 ↑                    │   └──→ REJECTED   (final)
                 └──── RETURNED ←─────┘
                  (registrant corrects and resubmits)

School:        APPROVED → SETUP_IN_PROGRESS → OPERATIONAL
                    └──────────┴───────────────┴──→ SUSPENDED ──→ (back to where it was)
```

Transitions are a table in `SchoolLifecycleService`. Each is a conditional
`UPDATE ... WHERE status IN (allowed)` inside a transaction with its audit
event, so two concurrent requests cannot both succeed, and nothing can skip a
state. Each action also names the states it may start from: reactivating is the
only way out of `SUSPENDED`, and "mark operational" is refused from it.

*Approval is separate from activation.* Approving creates the school in
`APPROVED`. It becomes `SETUP_IN_PROGRESS` when its administrator takes it up
and `OPERATIONAL` when the school's administrators finish setup
(`POST /schools/:id/setup/complete`) or a platform administrator marks it so.
Both are refused (`409 SETUP_INCOMPLETE`, naming what is missing) until every
*required* item of the setup checklist is complete. The checklist now covers the
school's own configuration; see [school configuration](school-configuration.md).

The platform list shows one **stage**: the registration status until approval,
then the school's status.

## Registration

- Self-service: anyone creates an account (`POST /onboarding/accounts`, public,
  limited per address by `SIGNUPS_PER_HOUR`), signs in, and starts a
  registration. A platform administrator can also create one on a school's
  behalf (no registrant account).
- Drafts may be incomplete. Submission is refused with the list of what is
  missing (`422`). Compulsory: school name, type, country and phone; the
  registrant's name and email; the proposed administrator's name and email.
  Address, ownership, registration numbers and documents are optional, so
  reviewers may have little to check a school against. Required documents (none
  at present) and identifier schemes come from a
  per-country catalogue (`registration-catalogue.ts`); Ghana has its own rules
  and any other country falls back to defaults, so adding a country is a
  catalogue entry.
- **Identifiers** (`registration_identifiers`) are `(scheme, value)` pairs:
  `gh.ges`, `gh.registrar_general`, `gh.tin`, `other`. A school may have none
  and say why. No identifier is assumed to exist or to be unique to a school.
- **Duplicates.** An identifier is unique among live registrations (normalised:
  case, spaces and punctuation ignored). The same registrant cannot hold two
  live registrations for the same country and school name. Beyond that, the
  review screen lists *possible* duplicates (same name or shared identifier)
  for a human to judge. Rejection frees an identifier.
- Uniqueness uses nullable `live_key` columns with ordinary unique indexes,
  nulled on rejection, because Prisma cannot represent partial indexes.
- Every submission is stored (`registration_submissions`) with a snapshot of the
  details, so resubmissions keep the history of what was reviewed and why it
  was returned.

## Documents

Metadata, ownership, review state and a storage reference are in PostgreSQL
(`registration_documents`); the **contents are in S3-compatible object
storage**, behind the `DocumentStorage` interface (`src/storage/`). PDF, PNG or
JPEG, at most 5 MiB, 20 per registration, checked by content signature and not
just the declared type.

- **Private.** The bucket is never public and nothing hands out a link to it.
  Downloads are streamed by the API after the usual permission checks (the
  registrant's own registration, or `platform.registrations.read`), as an
  attachment with `nosniff`. Responses and audit events never contain the
  storage key.
- **Integrity.** The SHA-256 and size recorded at upload are compared with the
  stored bytes on every download; a mismatch is `500 DOCUMENT_CONTENT_CORRUPT`
  and nothing is served. A missing object is `404 DOCUMENT_CONTENT_MISSING`;
  an unreachable store is `503 STORAGE_UNAVAILABLE`. Review decisions need no
  file access and keep working when storage is down.
- **Write order.** An upload is authorised, then the object is written under a
  fresh random key, then the row is recorded in a transaction. If recording
  fails the object is deleted again, so a row never points at nothing. An object
  orphaned by a crash between the steps is unreachable (no row refers to its
  key) and can be swept later.
- **Immutable.** Objects are never overwritten. "Removing" a document sets
  `removed_at`; the row and object are kept, and the platform can still read it.
- **Replaceable.** Only `RegistrationDocumentsService` uses `DocumentStorage`,
  and `StorageModule` binds it to a provider. Another provider means another
  implementation of four methods (`put`, `get`, `delete`, `check`); registration
  and review code does not change. A second, in-memory implementation in the
  tests runs the whole workflow to show this.

Each document has uploader, timestamps, SHA-256, and a review status with
reviewer and note. A rejected document needs a reason.

## Review and decision

Permissions: `platform.registrations.read | manage | review | approve`,
`platform.schools.manage`, `platform.dashboard.read`. A reviewer starts review,
checks identifiers and documents, then **returns** (reason, registrant may edit
and resubmit), **rejects** (reason, final) or **approves**. Approval requires
no rejected identifier (and any required document type accepted; none is required at present), and runs in
one transaction: school, administrator role, administrator appointment,
registration status, submission outcome, audit.

## Primary school administrator

Chosen at approval, as either the **registrant** (appointed immediately; they are
already authenticated) or **a named person**. A named person gets a one-time
invitation: 32 random bytes, only its SHA-256 is stored, valid 14 days, shown
once to the platform administrator (there is no email infrastructure yet).
The invitee either creates an account from it or, if they already have one,
accepts while signed in as the invited email. Pre-registering someone's address
cannot hijack the role, because the token is the proof. Appointing again
replaces an unused invitation, and is refused once an administrator is active.

The administrator holds a standard `school_admin` role per school, which holds
every school-scope permission in the catalogue and is re-synced when
permissions are added. It is an ordinary role, memberships and assignments,
so nothing here is special-cased in authorization.

## Suspension

`SchoolContextGuard` reads the school's status with the membership. Members of a
suspended school get `403 SCHOOL_SUSPENDED`; non-members still get `404`, so
status is not leaked. Nothing is deleted. Reactivation returns the school to the
state it was suspended from (`status_before_suspension`).

## Audit

Every decision, document action, material change, appointment and status change
writes an `audit_events` row in the same transaction, with actor and
`registration_id` / `school_id` for history queries. Personal data is recorded
as "changed", not as values. The platform history endpoint reads these rows.

## Known limits

No email delivery or verification (invitation links are handed over manually;
sign-up reveals whether an email exists, rate limited). Orphaned objects from a
crash mid-upload are not swept automatically. No virus scanning. A registration cannot be withdrawn by its registrant yet.
