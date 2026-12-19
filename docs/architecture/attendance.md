# Attendance management: design

Attendance records who was present in which class on which day (and session). It reads enrolments, classes, academic
years, staff and teaching assignments and changes none of them. Everything is per school: every table carries
`school_id` and its foreign keys are composite, so a register cannot point at another school's class, year, session,
staff member or enrolment.

## Configuration

- **Mode** (`attendance_settings`): `DAILY` (one register per class and day) or `SESSION` (one per class, day and
  session). No timetable is needed. Switching to `SESSION` needs at least one active session.
- **Statuses** (`attendance_statuses`): school-defined names with a description, an active flag, and a rule: the status
  *counts as present*, *counts as absent*, or is *not counted* (`PRESENT`, `ABSENT`, `EXCLUDED`). The standard four
  (Present, Absent, Late, Excused) are seeded. Statuses are switched off, never deleted.
- **Sessions** (`attendance_sessions`): school-named parts of the day.
- **Non-school days**: working weekdays stay in the school profile; `attendance_closures` holds single dates (holidays).

**Configuration never rewrites history.** When an entry is marked it stores the status's name and rule
(`status_name`, `counts_as`) and a register stores its session's name. Renaming a status or changing its rule affects
new marks only. Every configuration change is audited (`ATTENDANCE_CONFIGURATION_CHANGED`) with before and after.

## Registers and entries

`attendance_registers` is linked to school, academic year, class (unit) and optionally session, with the responsible
staff member, state and submission details. State is `DRAFT`, `SUBMITTED` or `REOPENED`; "incomplete" is a draft with
unmarked students. One register exists per school, class, date and session (a unique index with `COALESCE(session_id,
zero-uuid)` so daily registers are unique too).

Opening a register (under the school's write lock, so concurrent requests serialise) validates that the year and class
belong to the school, the class is active and belongs to the year (or to no year), the date is inside the year, not in
the future, a working day, and not a closure, and that the caller may work with the class. Entries are created for
every **eligible enrolment**: enrolled on or before the date, not ended before it, and in this class on that date. A
class change is stored as a placement-change transition, so the class on a date is read from the earliest transition
after it. A register with no eligible students is refused.

`attendance_entries` has one row per register and enrolment, with composite FKs to the register (so entry year and
class equal the register's) and to the enrolment (so enrolment, student and year agree). An entry with no status is
**unmarked**, which is different from absent; marking, submitting and reports never turn unmarked into anything else.

## Workflow

open or create → mark (single, ticked group, all unmarked, or API bulk) → review → submit → correction (separate
operation) → optional reopen.

- **Marking** works only on a draft or reopened register. Clearing a mark returns the student to unmarked.
- **Submit** records who and when. With unmarked students it needs `confirmIncomplete`.
- **Correction** works only on a submitted register. It needs a reason (5+ characters), inserts an
  `attendance_corrections` row (previous and new status, rule, remark, who, when, why) and then updates the entry.
- **Reopen** needs a reason and writes an `attendance_reopenings` row; the first submission's details are preserved.
  Edits while reopened each also write a correction row quoting the reopening reason. Submitting again records
  `resubmitted` in the audit.

Corrections and reopenings are insert-only: the runtime role has no UPDATE or DELETE on them, and a trigger refuses
changes by any role. A trigger on entries refuses any change to a submitted register's status or remark unless a
correction row written in the same transaction with the same new values exists, and refuses deleting its entries. So
submitted attendance cannot be altered except through a correction, even by direct SQL.

## Access

Permissions (`school.attendance.*`): `read`, `configuration.manage`, `registers.create`, `mark`, `submit`, `correct`,
`reopen`, `history.read`, `reports.read`, `export`, and `scope.all`. The migration grants all of them to existing
`school_admin` roles; other roles are untouched. New schools get them with the other school permissions.

**Class scope.** Operations are limited to classes by `scope.all`: people with it work with every class (administrators,
attendance officers); without it a person works only with classes their linked, active staff record teaches through a
teaching assignment (covering the register date for a register; not ended for lists and reports). A staff designation
alone grants nothing, and permissions are managed independently of assignments. A class or register outside scope is
reported as not found. Remarks are shown only to people who may mark or correct; correction history only to those who
may correct.

## Reports

Computed from `SUBMITTED` and `REOPENED` registers' entries (a reopened register keeps its figures until resubmitted).
Each row separates **eligible, marked, unmarked, present, absent, and not counted**. Attendance % = present ÷ (present +
absent) among marked entries, one decimal; not-counted statuses and unmarked students are outside it. Reports: by
class, date, year or session; per student (by year and date range, with the class and year each day was recorded in);
repeated absences (≥ N days); registers not yet submitted. CSV export (summary or entries) needs its own permission,
is audited (`ATTENDANCE_EXPORTED`), neutralises formula-leading cells, is capped at 10,000 rows, and omits remarks for
people who cannot see them.

## Audit and events

Config changes, register creation, marking (including bulk), submission, correction, reopening and export are audited in
the same transaction as the change, so a failed audit rolls the change back. `AttendanceEvents` is an in-process hook
announcing `attendance.absent`, `attendance.submitted` and `attendance.corrected` after commit. There is no notification
delivery or guardian messaging; this is only the foundation.

## Not included

Timetabling, grading, portals, transport, biometrics, GPS, payroll, disciplinary workflows, predictive analytics, offline sync.
