# Data import and export: development

See [the design](../architecture/data-import-export.md) for the lifecycle and rules. Code is in
`apps/api/src/data/`; pages are under `apps/web/src/app/(app)/schools/[schoolId]/data/`.

## Settings (`apps/api/.env`, all optional)

| Variable | Default | Meaning |
| --- | --- | --- |
| `IMPORT_MAX_BYTES` | 5 MiB (at most 20) | Largest upload |
| `IMPORT_MAX_EXPANDED_BYTES` | 50 MiB (at most 200) | What an XLSX may unpack to |
| `IMPORT_MAX_ROWS` | 20000 | Most rows in one file |
| `IMPORT_RETENTION_DAYS` | 90 | Then the source file and row contents are removed; the record of the import stays |
| `EXPORT_MAX_ROWS` | 100000 | Most rows in one export, and in any table of a full export (audit history is usually the largest) |
| `EXPORT_MAX_BYTES` | 100 MiB | Largest export file |
| `EXPORT_RETENTION_HOURS` | 72 | How long a file can be downloaded |
| `DATA_WORKER_INTERVAL_MS` | 1000 (0 in tests) | How often the worker looks for work; 0 turns it off |

Fixed limits: 100 columns and 2000 characters in a cell; in an XLSX also 50 sheets, 1000 archive parts and
500,000 distinct strings. The archive's directory is checked before anything is unpacked, and each part is
unpacked no further than the size it declares. ZIP64, encrypted, duplicate or unsafely named parts, macros and
external first sheets are refused.

## Upload limits

A file passes these in order. The smallest one wins.

| Layer | Default | Configure | When a file is over it |
| --- | --- | --- | --- |
| Upload form | the API's `IMPORT_MAX_BYTES` | follows the API | Said at once, nothing is sent |
| Reverse proxy or ingress | nginx: 1 MB, **too small** | e.g. `client_max_body_size 6m;` | The proxy's own 413 |
| Next.js, forwarding `/api` | 10 MB | `WEB_MAX_BODY_SIZE` (`apps/web/.env.local`, or the server's environment) | The body is cut off; a 500 after 30 s |
| API request body | larger of 6 MiB and `IMPORT_MAX_BYTES` + 1 KiB | follows `IMPORT_MAX_BYTES` | 413 "request entity too large" |
| Import | 5 MiB (`IMPORT_MAX_BYTES`) | up to 20 MiB | 413 "Files may be at most …" |

The default needs no change in Next.js. To allow more than about 9 MiB raise all three: for example
`IMPORT_MAX_BYTES=20971520`, `WEB_MAX_BODY_SIZE=21mb` and `client_max_body_size 21m;`. A browser test uploads a
5 MiB file through the web app. The reverse proxy line is nginx's documented behaviour; no proxy is part of this
repository, so it is not tested here. Larger limits mean more held in memory per request, and `IMPORT_MAX_ROWS`
may be reached first.

## Files accepted

CSV (comma, semicolon or tab; UTF-8, UTF-16 or Windows-1252) and XLSX (first worksheet). The content decides
the type, not the name. Macro workbooks, old `.xls` files and document type declarations are rejected. Formulas
are never evaluated: the saved value is read. Exported CSV cells that a spreadsheet would run are prefixed
with `'`, which import removes again.

## Import adapters

There are **nine** adapters. (The Stage 12 report's table had eight lines because it put fee configurations and
fee assignments on one.) Each step needs its import permission **and** the record permission here.
`test/data.db-spec.ts` pins this list.

| Adapter | Records written | Operations | Recognised as already there by | Record permission |
| --- | --- | --- | --- | --- |
| `STUDENTS` | Students and their person record | Create, safe update | Admission number (another name under it is a conflict); same name, and date of birth when given, needs a decision | `school.students.manage` |
| `GUARDIANS` | Guardian people and relationships | Create, safe update | Same name **and** phone or email is the same person, then the student link; name or contact alone needs a decision | `school.students.guardians.manage` |
| `STAFF` | Staff profiles (never accounts) | Create, safe update | Staff number (another name is a conflict); same name needs a decision | `school.staff.manage` |
| `ENROLLMENTS` | Enrolments | Create, historical | Student, year, class and dates; overlapping or differing ones conflict | `school.enrollments.manage` |
| `ATTENDANCE` | Registers and entries | Historical | Student, date and session | `school.attendance.mark`, `.registers.create`, `.scope.all`; `.submit` to submit |
| `EXAM_SCORES` | Component scores | Historical | Component, subject and enrolment | `school.exams.scores.enter`, `school.exams.scope.all` |
| `FEE_CONFIGURATIONS` | Fees of a year for classes | Create | Year and fee name; a class with another active fee conflicts | `school.fees.configurations.manage` |
| `FEE_ASSIGNMENTS` | Fees charged to students | Create | The enrolment's current fee | `school.fees.assignments.manage` |
| `FEE_PAYMENTS` | Past payments (no receipts) | Historical | Payment method and reference | `school.fees.payments.record` |

Rows about the same record within one file are caught too: identical ones are skipped, different ones conflict.

### What a safe update changes

Only values the file supplies; a blank never erases. Other columns are ignored, so a row differing only in
ignored columns reads as already recorded.

* **Students:** name spelling of the same name, gender, date of birth, contact and address fields, registration
  date, previous school and notes, extra fields. Never admission number, status or an archived record.
* **Guardians:** on the open relationship, its type, description and the five responsibility flags (making one
  primary follows the normal rule for the other). Never the person's name, contacts or occupation, the dates, or
  an ended relationship.
* **Staff:** name spelling, gender, date of birth, contact, address and emergency details, staff type,
  designation, date joined. Never staff number, status, date left, departments, linked account or an archived
  record.

### Test coverage

| Adapter | Database and API tests | Browser |
| --- | --- | --- |
| `STUDENTS` | Lifecycle, mapping, corrections, decisions, safe update, batching, retry, cancellation, permissions | Yes |
| `GUARDIANS` | Several students, namesakes, decisions; safe update (fields, failure, boundaries, repeat) | No |
| `STAFF` | Create without accounts; safe update (fields, archived, namesakes, failure, permission, repeat) | No |
| `ENROLLMENTS` | Current and past, policy, overlaps, repeats | No |
| `ATTENDANCE` | Statuses, blanks, drafts and submission, repeats | No |
| `EXAM_SCORES` | Components only, blanks, maxima, existing scores | No |
| `FEE_CONFIGURATIONS`, `FEE_ASSIGNMENTS` | Creation, repeats, conflicts | No |
| `FEE_PAYMENTS` | Balances, precision, currency, references, repeats, reversal, no receipts or notices | No |

## Permissions

| Permission | Allows |
| --- | --- |
| `school.imports.read` | Import list, status, history, templates |
| `school.imports.manage` | Upload, map, correct, cancel |
| `school.imports.review` | Row preview and error report |
| `school.imports.approve` | Approve and retry |
| `school.imports.templates.manage` | Save and remove mapping templates |
| `school.exports.manage` | Request and list exports |
| `school.exports.full` | Full school export |
| `school.exports.download` | Download files |

Upload, rows, approval and processing also need the permission of the records themselves (for example
`school.fees.payments.record`), and exports need the module's own read and export permissions. The migration
grants the new permissions to `school_admin` roles only.

## Adding an import or export

* **Import:** an `Adapter` (fields, policies, permissions, `plan`) listed by a provider in
  `import/registry.ts`, its type in `ImportType` and `schemas.ts`. `plan` must write nothing; writing happens in
  the returned `apply`, through the module's service. Raise `schemaVersion` when fields change.
* **Export:** a `Dataset` in `export/datasets.ts`. A new table must also be listed in `MODULES` in
  `export/export.service.ts`, and `PACKAGE_SCHEMA` updated with each migration (a test checks it).

## Tests

`src/data/files.spec.ts` (parsing, normalization, package checks), `test/data.db-spec.ts`,
`test/data-safe-update.db-spec.ts`, `test/data-export.db-spec.ts`,
`test/data-migration.db-spec.ts` and `apps/e2e/tests/data.spec.ts`.

## Limitations

* Document references in spreadsheets are not imported.
* A full export can be verified but not restored.
* A package holds at most 65,000 files (no ZIP64); the manifest's document list is held in memory.
* CSV and XLSX exports (not the full package) are built in memory, bounded by `EXPORT_MAX_ROWS`.
* A download is fetched from storage before the first byte is sent; with a much larger `EXPORT_MAX_BYTES` or
  slow storage that could pass the web proxy's 30 s wait.
* Imported payments have no receipts; examination totals, grades and approvals are not imported.
