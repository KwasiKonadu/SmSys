# Student management

Students, guardians, student documents, annual enrolment and progression. Code: `apps/api/src/students/`.
Screens: `apps/web/src/app/(app)/schools/[schoolId]/{students,progression,student-reports}`. It reads the
years, structure and subjects of [school configuration](school-configuration.md) and never writes them, and it
follows the same patterns as [staff management](staff-management.md) (school lock, audit, private storage).

## The central distinction

**A student is a permanent identity. An enrolment is that student's place in one academic year.**
Nothing on `students` or `people` names a class or a year (a test checks the columns). Where a student is,
was, or will be is a row in `enrollments`; a student can exist with no enrolment, or only past ones.
The student's own `status` (draft, active, inactive, graduated, withdrawn, transferred, archived) is not an
enrolment's status (enrolled, promoted, repeated, graduated, withdrawn, transferred out).

## People and students

`people` holds an identity once: names, preferred name, gender, date of birth, nationality, email, phones,
addresses, occupation. A student is a person plus a school record (`students`: admission number, status,
registration date, previous school and transfer notes, extra fields, photograph). A guardian is a person
too, so one guardian row serves every child and a person can in principle be both. Deleting a student deletes
their person only if the person is not somebody's guardian.

- **Names first.** Only a first and last name are required. A record is `ACTIVE` unless it is saved as a
  `DRAFT`.
- **Admission numbers** are given by the system: the year of registration and the school's next number for it
  (`2026-0001`). The forms never ask for one. A number that arrives with an imported record is kept. They are
  unique per school, compared ignoring case and punctuation, and stay reserved by archived records. A record
  from before this that has none gets one when it becomes active.
- **Status changes** are one endpoint. Leaving states (graduated, withdrawn, transferred) with a running
  enrolment need `endEnrollments: true`, which ends them in the same transaction with the matching outcome.
  Archiving or deactivating while enrolled is refused. Archived records cannot be edited until restored;
  restoring is changing the status back.
- **Delete** is only for records with no history at all; otherwise archive.
- Search covers names, preferred name, admission number, and the student's own email and phone.

## Guardians (`student_guardians`)

One row per person and student, with its own start and end dates:

| Field | Meaning |
| --- | --- |
| `relationshipType` | parent, guardian, or other, plus a free `relationshipLabel` ("Aunt") |
| `isPrimaryContact` | at most one open per student, enforced by a partial unique index; naming another moves the role |
| `isEmergencyContact`, `hasFinancialResponsibility`, `canCollectStudent`, `hasEducationalResponsibility` | independent flags |
| `extra` | school-defined attributes |

A person has one open relationship to a student at a time (index); ending keeps the row, clears the primary
flag, and a new relationship can be added afterwards. A student cannot be their own guardian. Editing the
person's details through any relationship changes them for every child. There is no login, account or portal
column: a future portal can reference the relationship row without changing it.

## Documents and photograph

Same design as staff documents: PDF, PNG or JPEG up to 5 MiB (content checked), school-defined category,
title, issue and expiry dates, uploader and time, private storage under
`schools/<school>/students/<student>/documents/<random>`, bytes read only through the API after a permission
check and verified against the stored SHA-256, soft removal (row and object stay). **Reading documents has
its own permission**, separate from reading the profile; so do guardians. The photograph is PNG or JPEG up to
1 MiB, verified when served.

## Enrolment (`enrollments`)

Student, academic year, unit, status, enrolled and ended dates, roll number, placement note.

- A student can be enrolled only when `ACTIVE`. The year must not be completed or archived. The unit must
  belong to the school, be active, and be either not tied to a year or tied to this one.
- **One running enrolment per student per year** (partial unique index). The rule is per year, not per school:
  where the school allows overlapping years (parallel calendars), a student can run in several years at once.
  Nothing assumes one school-wide calendar.
- **Changing class** in a running enrolment is a recorded movement (from, to, who, when, note), kept in
  `enrollment_transitions`. Roll number and note are plain edits. Placements in completed years are frozen.
- **Ending** an enrolment by transfer, withdrawal or graduation sets that enrolment's outcome and end date and
  writes a movement. It never decides the student's status on its own; see the rules below.

### Student status and enrolment endings

1. An enrolment's outcome is recorded on that enrolment only and is never rewritten by what happens to another.
2. After ending an enrolment (singly or in progression) the service counts the student's other running
   enrolments, in the same transaction and under the school lock. If any remain, the student's status is not
   changed.
3. If none remain, a leaving outcome sets the student's status from that operation: withdraw to `WITHDRAWN`,
   transfer to `TRANSFERRED`, graduate to `GRADUATED`. Promote and repeat continue in a new enrolment and change
   nothing. So a student who withdrew from one calendar and later graduated from the other is `GRADUATED`;
   the earlier withdrawal stays on its enrolment.
4. Only an `ACTIVE` student is moved this way; a student with any other status keeps it.
5. A student-level change (`POST students/:id/status`) is explicit: for a leaving status with running
   enrolments it needs `endEnrollments: true` and ends all of them with the matching outcome; other
   statuses are refused while enrolments run.
6. A leaver cannot be enrolled until made active again on purpose. A student who stayed active can be enrolled
   again, even in the year they withdrew from, as a new enrolment beside the ended one.
7. The audit entry for an ending records `studentStatusChanged` and `remainingEnrollments`.
- Units, academic years and offerings with enrolments cannot be deleted (409), only archived.

## Progression

`GET progression/preview?sourceYearId&sourceUnitId&targetYearId` lists active students with a running
enrolment there and proposes an outcome: promotion to the next unit of the same kind (next higher
`sortOrder`), graduation at the last level, nothing for a student already placed in the target year.
`POST progression` confirms a list of decisions, one per enrolment, each with its own outcome
(`PROMOTE`, `REPEAT`, `TRANSFER`, `WITHDRAW`, `GRADUATE`) and target class.

- **All or nothing.** Everything is validated first under the school lock and every problem is returned
  together (`400 PROGRESSION_INVALID`, `problems[]`); then it is applied in one transaction. A failure
  anywhere, including the audit write, leaves nothing changed.
- Promotion and repeat end the old enrolment (`PROMOTED`, `REPEATED`) and begin a new one in the target
  year; leaving outcomes end it and set the student's status. A repeat may target the same year.
- The source year may be completed (the usual case) but not archived; the target must be open.
- A `progression_batches` row records who, when, from which year and class, into which year; each student's
  movement is linked to it. Confirming twice fails the second time because the old enrolments have ended.

## Permissions

| Permission | Allows |
| --- | --- |
| `school.students.read` / `.manage` | directory and profiles, photograph / register, edit, status, delete |
| `school.students.guardians.read` / `.manage` | see guardians and their contact details / add, change, end |
| `school.students.documents.read` / `.manage` | view and download / upload, edit, remove |
| `school.students.reports.read` | summary, history, CSV export |
| `school.enrollments.read` / `.manage` | view enrolments, movements and batches / enrol, change class, end |
| `school.progression.manage` | preview and confirm progression |

Administrator roles hold all of them (the migration grants them to existing roles).

## Audit

`STUDENT_CHANGED`, `STUDENT_GUARDIAN_CHANGED`, `STUDENT_DOCUMENT_CHANGED`, `STUDENT_ENROLLMENT_CHANGED`,
`STUDENT_PROGRESSION`, each with the actor and a `metadata.action`. Updates list changed field **names**;
values are copied only for names, admission number, status and similar. Dates of birth, gender, contact
details, addresses, occupation, previous-school notes and guardian notes are never written to the log.

## Known limits

- Search does not look at guardians' contact details.
- The proposed next class is the next higher `sortOrder` of the same kind; schools with other progressions
  adjust per student.
- Enrolment validity of a year-scoped unit is checked in the service (the database enforces school
  consistency and the one-running-enrolment rule).
- No guardian portal, no student login, no attendance, fees, results or timetable; those are later stages.
- Documents are not scanned for malware and soft-deleted files stay in storage.
- A student cannot go back to being a draft.
