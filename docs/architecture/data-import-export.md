# Data import, export and migration

One import engine and one export service, in `apps/api/src/data/`. Business modules plug in as **adapters**
(import) and **datasets** (export); no module has its own engine.

## Import lifecycle

```
UPLOADED → MAPPING_REQUIRED → VALIDATING → READY_FOR_REVIEW → APPROVED → PROCESSING → COMPLETED
                  ↑               ↓ VALIDATION_FAILED                                  COMPLETED_WITH_ERRORS
                  └─ mapping, corrections and decisions return here                    FAILED → (retry) APPROVED
CANCELLED from any state that is not finished
```

Every change of state is written to `import_events` (insert-only) in the same transaction. A database trigger
stops a finished or cancelled import from changing state.

1. **Upload** reads the file once, keeps the original in private storage and stages each row as text in
   `import_rows`. No business record is touched.
2. **Mapping** ties source headers to the adapter's fields; a school can save it as a template.
3. **Validation** (in the background) normalizes each row, plans what it would do and records that: create,
   update, skip, or a problem. It writes nothing outside `import_rows`.
4. **Review.** A person corrects values, decides possible duplicates, or remaps; each change revalidates.
5. **Approval** is explicit, names the revision that was reviewed, and needs the permissions of the underlying
   records.
6. **Processing** works in batches of 100 rows. Each batch is one transaction that locks the import and the
   school, plans each row again, applies it, and records the outcome. A crash rolls the whole batch back, so a
   retry neither skips nor repeats rows. The approver's permissions and the school's status are rechecked for
   every batch.

A person is never merged on a name alone. A name (or a contact detail) that matches a recorded person, or one an
earlier line of the same file will create, needs a decision.

Validation and processing run the **same** `plan` function, so the preview cannot drift from what happens. If the
records changed in between, the row fails instead of doing something that was not approved.

## Ownership

| Data | Owner |
| --- | --- |
| Business records | The business module; adapters call its service methods and rules |
| Import job, rows, events, templates | The data module |
| Which import created a record | `import_rows.entity_id` (business tables are unchanged) |
| Source files and export files | Private object storage, under the school's prefix |

Imports never send notifications, never create user accounts and never grant permissions.

## Import policy

| Policy | Meaning |
| --- | --- |
| `CREATE_ONLY` | New records; anything already there is skipped or reported as a conflict |
| `SAFE_UPDATE` | Also fills or replaces profile fields that the file supplies. Never status, numbers, archived records, or blanking a value |
| `HISTORICAL` | Adds past records (old enrolments, payments, attendance, scores). Never changes existing ones |

| Adapter | Policies |
| --- | --- |
| Students, guardians and relationships, staff | Create only, safe update |
| Enrolments | Create only, historical |
| Fee configurations, fee assignments | Create only |
| Fee payments, attendance, examination scores | Historical |

## Historical and financial integrity

* Money is decimal text end to end; more than two decimal places or another currency is rejected.
* A payment needs a method and a reference. The same method and reference is one payment, so importing a file
  twice records nothing twice. Payments are inserted through the payment service: balance and immutability rules
  apply. **No receipt is issued**; a source receipt number is kept in the payment's notes. There is no opening
  balance: a column whose heading says balance or arrears cannot be mapped to an amount.
* Attendance keeps the school's own statuses. A blank status is an error. Imported registers are drafts unless
  the school asks for complete ones to be submitted; the submission carries the importer and today's time.
* Examinations: only **component scores** (or absent / exempt) into an existing, active examination. Totals,
  grades and approvals are not imported; they come from the school's normal calculate, review and approve steps.

## Exports

A request becomes a job. A worker writes CSV or XLSX to private storage; the file expires (72 hours by default)
and is downloaded through the API, which checks permissions again. There are no public or signed URLs. Every
request, file and download is audited.

### School export and platform export are different things

A **full school export** (separately permitted) is the school's own data: what the school entered, what the
application recorded for it, and the history of who did what in it. It is **not** a platform or administrative
export of the installation. There is no platform-level export; a platform operator's copy of everything is a
database and storage backup.

| In the school package | Stays with the platform, or is left out |
| --- | --- |
| School records of every module, members and roles, invitations | Registration applications, their documents, submissions and identifiers |
| Audit events that name the school | Events naming no school (sign-ins, account security), and registration or review events even when they name the school |
| Import jobs, history, templates, row outcomes; export history | Imported source files and row contents (they expire), export files |
| Notification events, notifications, deliveries and attempts, preferences | Push subscriptions and unsubscribe links (device and link credentials) |
| Documents, photographs, logo | Passwords, sessions, token hashes, storage keys |

The platform reviewer's note on the school (`schools.status_reason`) and the reason on a status change are
removed. Audit events keep their identifier, type, time, actor and subject identifiers and metadata; the
platform's `registration_id` reference is removed. `actor_is_member` says whether the actor is in
`users.jsonl`; platform staff appear by identifier only. A new audit event type must be classified in
`SCHOOL_AUDIT` (`export.service.ts`) before the code compiles.

Because it carries history, a full export also needs `school.history.read`,
`school.notifications.history.read` and `school.imports.read`, besides the module and document permissions.

### Package

```
data/<module>/<table>.jsonl     one row per line, identifiers and relationships kept
documents/<table>/<kind>-<id>   document, photo and logo bytes, listed with their owners
manifest.json                   format, version, database schema, school, time, files with sizes, SHA-256,
                                record counts, dependencies, what is not included
```

Modules are `school`, `academic`, `staff`, `students`, `fees`, `attendance`, `exams`, `communication`,
`procurement`, `data` and `audit`. `dependsOn` lists the files holding the rows that a file's foreign keys point to. The audit and
history files may also name people who are not members.

The package is written to a temporary file as it is read: rows come from database cursors 500 at a time and
documents one at a time, so memory does not grow with the school. It is then streamed to private storage, and a
download is fetched to a temporary file, checked against its SHA-256 and streamed. Temporary files are removed
afterwards; any left by a crash are swept after six hours. An export that fails or passes a limit is marked
failed, its stored object (if any) is removed, and it can never be downloaded. There is no user cancellation of
an export.

`verifyPackage` (`pnpm --filter api package:verify <file>`) checks a package's version, checksums, record counts and
dependencies. It reads the archive's directory and streams one entry at a time, so memory does not grow with the
package. Stored documents, photographs and logos are compared with their recorded digests while a package is
built; a damaged one stops the export. Restoring a package is not implemented: it is meant for a system with a
compatible schema version.

A package may hold `EXPORT_PACKAGE_MAX_ROWS` rows of a table (5 million); `EXPORT_MAX_ROWS` applies to ordinary
exports only.

Ordinary CSV and XLSX exports are written to disk in chunks. At the 100,000-row limit (12 columns) peak memory of
the writing process was about 210 MiB for CSV and 250 MiB for XLSX, including the rows themselves.

## Migration strategy for a school

Configure years, classes, subjects, statuses, payment methods and examinations first, then import in this order:
students → guardians → staff → enrolments → fee configurations → assignments → payments → attendance → scores.
Each step is validated against what the earlier ones created.
