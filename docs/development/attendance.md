# Attendance: working on it

Design: [architecture](../architecture/attendance.md).

## API (all under `/schools/:schoolId/attendance`)

| Area | Routes |
| --- | --- |
| Configuration | `GET settings`, `PATCH settings` (mode), `POST statuses`, `PATCH statuses/:id`, `POST sessions`, `PATCH sessions/:id`, `POST closures`, `DELETE closures/:id` |
| Registers | `GET registers`, `POST registers`, `GET registers/:id`, `GET registers/:id/corrections` |
| Marking | `PUT registers/:id/entries`, `POST registers/:id/mark-all`, `POST registers/:id/refresh` |
| Workflow | `POST registers/:id/submit`, `POST registers/:id/corrections`, `POST registers/:id/reopen` |
| History and reports | `GET students/:studentId`, `GET reports/summary`, `GET reports/repeated-absences`, `GET reports/open-registers`, `GET export?kind=summary\|entries` |

Errors follow the other modules: `400` with `"field: message"`, `409` with a `code` (`REGISTER_EXISTS` (with
`registerId`), `NOT_A_SCHOOL_DAY`, `ACADEMIC_YEAR_LOCKED`, `NO_ELIGIBLE_STUDENTS`, `NO_ATTENDANCE_SESSIONS`,
`REGISTER_SUBMITTED`, `REGISTER_INCOMPLETE` (with `unmarked`), `REGISTER_ALREADY_SUBMITTED`, `REGISTER_NOT_SUBMITTED`,
`REGISTER_NOT_DRAFT`, `NO_CHANGE`). A class or register outside the caller's scope returns `404`.

## Screens

Attendance (open a register, recent registers, filter by state), Register (marking sheet with per-student status and
remark, tick-and-apply, mark all unmarked, find, review and submit, correct, reopen, corrections), Attendance
settings (mode, statuses, sessions, days without school), Student attendance history, Attendance reports (with CSV
export), and a link from a student's profile.

## Tests

- `apps/api/test/attendance.db-spec.ts`: configuration, registers and eligibility (mid-year enrolment, withdrawal,
  class change), duplicates and concurrency, marking and bulk marking, unmarked vs absent, submission, corrections,
  reopening, database-level immutability, audit-failure rollback, a permission matrix over every route, teacher
  scope from teaching assignments, officer and supervisor roles, tenant isolation, reports, history, CSV and events.
- `apps/api/test/attendance-migration.db-spec.ts`: existing administrator roles gain the attendance permissions and
  schools get default settings and statuses; other roles are untouched.
- `apps/e2e/tests/attendance.spec.ts`: configuration, opening a register, marking, review and submission with an
  unmarked student, correction, reopening, history, reports, export and access by outsiders.

When a migration is regenerated, the hand-written tail (constraints, revokes, triggers, seeds, grants) must be appended again.
