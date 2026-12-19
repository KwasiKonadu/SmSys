# Student management: working on it

Design: [architecture](../architecture/student-management.md).

## API (all under `/schools/:schoolId`)

| Area | Routes |
| --- | --- |
| Students | `GET/POST students`, `GET/PATCH/DELETE students/:id`, `POST students/:id/status` |
| Fixed names first | `students/export`, `students/summary`, `students/history` (declared before `:id`) |
| Photograph | `GET/PUT/DELETE students/:id/photo` |
| Documents | `GET/POST students/:id/documents` (raw file, metadata in the query), `GET .../:documentId/content`, `PATCH/DELETE .../:documentId` |
| Guardians | `GET/POST students/:id/guardians`, `PATCH students/:id/guardians/:relationId`, `POST .../:relationId/end`, `GET guardians?search`, `GET guardians/:personId` |
| Enrolment | `GET/POST students/:id/enrollments`, `GET enrollments`, `PATCH enrollments/:id`, `POST enrollments/:id/end` |
| Progression | `GET progression/preview`, `POST progression`, `GET progression-batches[/:id]` |

Errors follow the other modules: `400` with `"field: message"` entries, `409` with a `code`
(`ADMISSION_NUMBER_TAKEN`, `STUDENT_HAS_ENROLLMENT`, `ENROLLMENT_EXISTS`, `ACADEMIC_YEAR_LOCKED`,
`GUARDIAN_EXISTS`, `PROGRESSION_INVALID`, `STALE_UPDATE`, ...). Updates accept `expectedUpdatedAt`.

## Screens

Students (directory with filters, paging and export; register; profile with edit, status, photograph,
enrolment, guardians, documents and history), Progression (choose year, class and target; adjust each
student; review; confirm; earlier progressions), Student reports.

## Tests

- `apps/api/test/student.db-spec.ts`: records, numbers, guardians, documents, enrolment (including parallel
  calendars), progression (mixed outcomes, all-or-nothing, concurrency, rollback), a permission matrix over
  every route, tenant isolation (API and database), audit, reports and CSV.
- `apps/api/test/student-migration.db-spec.ts`: existing administrator roles gain the new permissions.
- `apps/e2e/tests/students.spec.ts`: the administrator's workflows in the browser. As in the staff spec, wait
  for the request itself instead of a message Next may remember, and open profiles with `openProfile`.
