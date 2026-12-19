# Staff management

Staff records, departments, staff documents and teaching assignments. Code:
`apps/api/src/staff/`. Screens: `apps/web/src/app/(app)/schools/[schoolId]/{staff,departments,teaching,reports}`.
It builds on [school configuration](school-configuration.md) (years, structure, subjects) and
[identity and access](identity-and-access.md); it adds no second subject, class or account system.

## Principles

- **A staff profile is not an account.** A person can be on the staff list without ever signing in. An
  account never becomes a profile on its own. Linking is optional, done by someone allowed to, and only to an
  existing member of the same school (see below).
- **History is kept.** Staff who have taught are archived, not deleted. Assignments are ended, not removed.
  Documents are removed softly. Completed years' teaching cannot be changed.
- **Everything belongs to one school, and the database says so.** Every table has `school_id` and every
  reference is a composite key including it. Routes take the school from the path; the guards check the
  caller's membership first.
- **Writes take turns per school.** They run through `SchoolConfigService.write`, the same per-school lock as
  configuration, so a staff number, an account or an assignment is never claimed twice by racing requests,
  and teaching is validated against the structure as it is at that moment. Every change is audited in the
  same transaction.

## Records (`staff`)

Names are the only required fields; the rest can be filled in later. Fields: staff number, first, other and
last names, gender, date of birth, email, phone, address, town, region, nationality, emergency contact,
category (`TEACHING` or `NON_TEACHING`), designation, date joined and left, status, and `extra` (up to 20
short school-defined label/value pairs).

- **Staff number** is unique within a school, compared ignoring case and punctuation (`T-001` = `t001`), and
  stays reserved by archived records. It is not unique across schools. Records without one are unrestricted.
- **Status**: `ACTIVE`, `INACTIVE`, `LEFT`, `ARCHIVED`. `LEFT` records a date left (not before the date joined).
  Moving someone out of `ACTIVE` with open teaching is refused (`409 STAFF_HAS_ASSIGNMENTS`) unless the request
  says `endAssignments: true`, which ends them in the same transaction. The same step clears their headship of
  departments. Changing category to non-teaching is refused while teaching is open.
- **Delete** only if the record has never had teaching, documents or headship (`409 STAFF_IN_USE`; archive instead).
- The directory lists current staff by default (active and inactive); `status` or `scope=all` shows the rest.
  It searches names, number, email and phone, filters by category, status, department, designation and
  account, sorts, and pages (25, at most 100).
- Photograph: PNG or JPEG up to 1 MiB, in private object storage under
  `schools/<school>/staff/<staff>/photo/<random>`, verified against its recorded digest when served.

## Accounts

`PUT/DELETE /schools/:id/staff/:staffId/account` (`school.staff.accounts.manage`). The user must be an
**active member of this school** with an **active account**, and not already linked to another staff record
in the school. The database enforces both: a composite foreign key `(user_id, school_id)` to the school
membership, and a unique `(school_id, user_id)`. A person who is staff at two schools has one record in each.
Deactivating an account or ending a membership changes nothing on the staff record (the profile shows the
account's state). Unlinking only clears the link.

People are invited to a school under **People & access** (see
[members and roles](identity-and-access.md#members-and-roles)); staff are then linked to accounts that belong to it.

## Departments and designations

Named by the school; no fixed list or hierarchy. Departments have a description, an active or inactive status,
an optional head (who must be active staff and is added as a member), and members; a person can be in several.
Inactive departments take no new members. Deleting needs no members (otherwise make it inactive). A head who is
removed from the department, or who leaves, stops being head. A **designation** is a job title and has no
effect on permissions or roles.

## Teaching assignments (`teaching_assignments`)

An assignment ties one teacher to one academic year and either a **unit** (a class teacher; `offering_id`
empty) or a **subject offering** (which carries its unit) from the school's own structure.

- Several teachers can hold one offering; one teacher can hold many. An identical open assignment is refused
  (`ASSIGNMENT_EXISTS`); creating several at once is all-or-nothing.
- Only **active teaching staff** are assigned; the year must not be completed or archived (`ACADEMIC_YEAR_LOCKED`).
  Units and offerings must belong to the school, be active, and, if year-scoped, belong to the chosen year.
  The database also refuses an offering paired with a different unit, and anything across schools.
- **Ending** sets `ended_on` (not before `started_on`); the row stays. Reassigning is ending and creating again.
  Only notes and the start date of an open assignment can be changed.
- Subject offerings, units and years that have assignments cannot be deleted (`OFFERING_IN_USE`, `UNIT_IN_USE`,
  `ACADEMIC_YEAR_IN_USE`); archive or make them inactive.
- Views: `GET teaching-assignments` (filters: year, teacher, unit, offering, subject, state) and
  `GET teaching-view?academicYearId` (by class and by subject, with ended ones on request), so earlier years
  can be reviewed.

## Documents (`staff_documents`)

Category (school-defined text, with common suggestions), title, file (PDF, PNG or JPEG, up to 5 MiB, content
checked), issue and expiry dates, uploader and time. Bytes live in private storage, read only after
permission checks, and verified against the recorded SHA-256 when downloaded; nothing links to storage.
Removal is soft (`removed_at`, `removed_by`): the row and object remain, and the file is no longer offered.
`expired` is computed when read. No workflow, reminders or approvals: this is not an HR system.

## Reports and export

`GET staff/summary` (status, category, designation, department, teaching load for a year, documents expired or
expiring within 60 days), `GET staff/history[?staffId]`, and `GET staff/export` (CSV of the filtered directory,
up to 10,000 rows, UTF-8 with a byte-order mark). Cells starting with `= + - @` or a tab or return are prefixed
with `'` so a spreadsheet does not run them. Each export is audited with its filters and row count, not its data.

## Permissions

| Permission | Allows |
| --- | --- |
| `school.staff.read` | directory, profiles, photographs, departments |
| `school.staff.manage` | create, edit, change status, delete, photograph |
| `school.staff.accounts.manage` | link and unlink accounts, list candidates |
| `school.staff.departments.manage` | departments, designations, membership |
| `school.staff.documents.read` / `.manage` | view and download / upload, edit, remove documents |
| `school.staff.reports.read` | summary, history, export |
| `school.teaching.read` / `.manage` | view / assign, change, end |

The administrator role holds all of them (the migration grants them to existing administrator roles).
Documents are separate from the profile on purpose: reading a profile never exposes its documents.

## Audit

`STAFF_CHANGED`, `STAFF_DEPARTMENT_CHANGED`, `STAFF_DOCUMENT_CHANGED`, `TEACHING_ASSIGNMENT_CHANGED`, each with
the actor and `metadata.action` (created, updated, status_changed, archived, restored, account_linked,
account_unlinked, photo_*, exported, member_added, head_removed, uploaded, removed, assigned, ended, ...).
Updates list the **names** of changed fields; values are copied only for non-personal fields (names, number,
category, designation, dates joined). Gender, dates of birth, contact details, addresses and additional information
are never written to the log, and neither are storage keys or file contents.

## Known limits

- No invitation flow for new school members; staff link to existing members only.
- Departments have no hierarchy and no period of membership: history of who belonged when is in the audit log.
- Teaching assignments have no timetable, periods, hours or workload rules.
- A completed year's open assignments are not closed automatically; the year is simply read-only.
- Documents are not scanned for malware, have no expiry reminders, and are not removed from storage on soft delete.
- Search is a case-insensitive "contains" over a few columns; no full-text or fuzzy search yet.
