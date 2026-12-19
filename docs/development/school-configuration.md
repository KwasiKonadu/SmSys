# School configuration: working on it

Design: [architecture](../architecture/school-configuration.md).

## API

All under `/schools/:schoolId` (the school must be one the signed-in user is an
active member of; otherwise `404`). Reads need the matching read permission,
writes the matching manage permission; routes with no declaration are denied.

| Area | Routes |
| --- | --- |
| Settings | `GET/PATCH settings`, `GET/PUT/DELETE logo` (raw PNG/JPEG body), `GET configuration-history` |
| Years | `GET/POST academic-years`, `GET/PATCH/DELETE academic-years/:id`, `POST academic-years/:id/{schedule,unschedule,activate,complete,archive,restore}` |
| Periods | `POST academic-years/:id/periods`, `PATCH/DELETE academic-periods/:id` |
| Structure | `GET structure[?academicYearId=]`, `POST/PATCH/DELETE structure/kinds[/:id]`, `POST/PATCH/DELETE structure/units[/:id]` |
| Subjects | `GET/POST subjects`, `PATCH/DELETE subjects/:id`, `POST subjects/:id/offerings`, `PATCH/DELETE subject-offerings/:id`, `POST/PATCH/DELETE subject-categories[/:id]` |
| Setup | `GET overview` (includes the checklist), `POST setup/complete` |

Validation failures are `400` with `"field: message"` entries the screens show
beside the field. Rule violations are `409` with a `code` (for example
`ACADEMIC_YEAR_OVERLAP`, `ACADEMIC_YEAR_LOCKED`, `UNIT_IN_USE`, `STALE_UPDATE`,
`SETUP_INCOMPLETE`).

## Adding to it

- New write: go through `SchoolConfigService.write(schoolId, tx => ...)`, record
  an audit event with `config.record(...)` inside it, and filter every query by
  the `schoolId` argument, never by client input.
- New table: `school_id` column, composite foreign keys to parents including it,
  `@@unique([schoolId, id])` so children can reference it.
- New permission: add it to `school-config.permissions.ts`. New schools' roles
  get it automatically; existing roles need a migration that inserts it into
  `school_role_permissions` (see `school_configuration`), or the checklist item
  `administrator_role_current` stays incomplete.
- New setup item: add it in `apps/api/src/schools/setup-items.ts` with
  `required` set deliberately.

## Tests

- `apps/api/test/school-configuration.db-spec.ts`: settings, logo, years,
  periods, structure, subjects, checklist, permissions on every route, tenant
  isolation (also at the database), audit, concurrency and rollback.
- `apps/e2e/tests/school-configuration.spec.ts`: the administrator's screens
  from first visit to opening the school; access by anonymous visitors, other
  schools' members and platform staff. The journey and approval-path browser
  specs now finish setup through the screens before the school can open.
- Browser tests: wait until a page is interactive (`open(page, path)`) before
  typing into forms, or input made before hydration is lost.
