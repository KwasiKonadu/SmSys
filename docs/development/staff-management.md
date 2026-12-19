# Staff management: working on it

Design: [architecture](../architecture/staff-management.md).

## API (all under `/schools/:schoolId`)

| Area | Routes |
| --- | --- |
| Staff | `GET staff`, `POST staff`, `GET/PATCH/DELETE staff/:id`, `POST staff/:id/status` |
| Fixed names first | `staff/export`, `staff/summary`, `staff/history`, `staff/account-candidates` (declared before `:id`) |
| Account, photo | `PUT/DELETE staff/:id/account`, `GET/PUT/DELETE staff/:id/photo` |
| Departments | `GET/POST staff-departments`, `GET/PATCH/DELETE staff-departments/:id`, `POST staff-departments/:id/members`, `DELETE staff-departments/:id/members/:staffId`, `PUT staff/:id/departments` |
| Designations | `POST staff-designations`, `PATCH/DELETE staff-designations/:id` |
| Documents | `GET/POST staff/:id/documents` (raw file body, metadata in the query), `GET .../:documentId/content`, `PATCH/DELETE .../:documentId` |
| Teaching | `GET/POST teaching-assignments`, `PATCH teaching-assignments/:id`, `POST teaching-assignments/:id/end`, `GET teaching-view?academicYearId` |

Errors follow school configuration: `400` with `"field: message"` entries, `409` with a `code`
(`STAFF_NUMBER_TAKEN`, `ACCOUNT_IN_USE`, `STAFF_HAS_ASSIGNMENTS`, `ASSIGNMENT_EXISTS`,
`ACADEMIC_YEAR_LOCKED`, `STALE_UPDATE`, ...). Updates accept `expectedUpdatedAt`.

## Screens

Staff (directory with filters and paging, add, profile with edit, status, photograph, departments, account,
documents, teaching and history), Departments (and one department's members), Teaching (by class and by
subject, per academic year), Staff reports. The filter forms are plain GET forms, so filtered views have
shareable URLs.

## Tests

- `apps/api/test/staff.db-spec.ts`: records, numbers, accounts, departments, teaching, documents and photos,
  a permission matrix over every route (each narrow permission opens only its own), tenant isolation (also at
  the database), audit attribution, reports and CSV export, concurrency and rollback.
- `apps/api/test/staff-migration.db-spec.ts`: existing administrator roles gain the new permissions.
- `apps/e2e/tests/staff.spec.ts`: the administrator's workflows in the browser. Pages Next remembers keep
  their old messages (a "Saved." from the last visit), so tests wait for the request itself, and open
  profiles with `openProfile` (waits for the heading) before touching a form.
