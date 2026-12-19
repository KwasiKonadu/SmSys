# School configuration and academic structure

What an approved school sets up before it opens, and what later modules (staff,
students, enrolment, attendance, examinations) will build on. Code:
`apps/api/src/school-config/`. Screens: `apps/web/src/app/(app)/schools/[schoolId]/`.

## Principles

- **The school defines its own shape.** No fixed hierarchy, term pattern or
  naming convention is built in. Tiers, units, periods, subject categories and
  year names are data the school enters.
- **Every row belongs to one school, and the database says so.** Each table has
  `school_id`, and every reference between them is a composite foreign key that
  includes it, so a row cannot point at another school's row even if the
  application is wrong. Routes take the school from the path and the access
  guards verify membership before any handler runs.
- **History is kept.** Completed years are read-only. Things in use are archived
  or made inactive, not deleted. Every change is audited with the actor.
- **One writer per school at a time.** All writes go through
  `SchoolConfigService.write`, a transaction that locks the school's settings
  row. Concurrent changes take turns and each validates against what the last
  left, so there are no two overlapping years, duplicate names or double
  activations. Different schools never wait on each other.

## Settings (`school_profiles`)

One row per school, created on first use from the registration it was approved
from (and by the migration for existing schools). Regional defaults (time zone,
currency, locale, date format) come from the country and must be confirmed.

| Group | Fields |
| --- | --- |
| Identity | `shortName`, `motto`. The registered name, status and identifiers stay on `School` and the registration: shown, never editable by the school. A request naming them is refused (`400`, strict schema). |
| Contact and location | email, phone, website, country, region, district, town, address, digital address |
| Regional | time zone (validated against the IANA list), currency (ISO code), locale, date format |
| Operations | week start, school days, `usesAcademicPeriods`, `allowOverlappingYears`, `yearNaming` (`SPAN` "2026/2027", `START` "2026", `CUSTOM`) |
| Branding | accent colour, logo |

The **logo** (PNG or JPEG, up to 1 MiB, content checked) is kept in the same
private object storage as registration documents, under
`schools/<schoolId>/logo/<random>`, and served by `GET /schools/:id/logo` to the
school's members. Replacing or removing it deletes the old object after the
change is recorded; a failure before that removes the new object again.

The profile is **confirmed** when a save leaves nothing required missing
(contact, region, town, address). That is what the checklist item checks.

Updates may carry `expectedUpdatedAt`; if the record changed since, the API
answers `409 STALE_UPDATE` instead of overwriting.

## Academic years and periods

States: `DRAFT → UPCOMING → ACTIVE → COMPLETED → ARCHIVED`, by actions
`schedule`, `unschedule`, `activate`, `complete`, `archive`, `restore`
(`POST academic-years/:id/<action>`); any other move is `409`.

- Years are dates (`date`, no time zone), a name unique within the school
  (ignoring case and punctuation) and a length of at most two years.
- Unless the school allows overlapping years: no two non-archived years overlap
  in dates, and only one is `ACTIVE` (`ACADEMIC_YEAR_OVERLAP`,
  `ANOTHER_YEAR_ACTIVE`).
- `COMPLETED` and `ARCHIVED` years are history: dates, periods and the units of
  year-scoped tiers cannot change (`ACADEMIC_YEAR_LOCKED`). Restoring from the
  archive returns a year to `COMPLETED`. Only a `DRAFT` year with nothing
  attached can be deleted.
- Periods have a school-chosen name and dates, sit inside their year, never
  overlap and are ordered by date. A year cannot be changed to exclude its
  periods. A school with `usesAcademicPeriods = false` has none and the
  checklist does not ask for them.

## Academic structure

Three tables, no fixed vocabulary:

- **`structure_kinds`**: tiers the school names ("Stage", "Grade", "Form",
  "Class", "Stream", "House"...), each with a `rank` (broad to narrow) and
  `yearScoped` (repeated for each academic year, as classes usually are).
- **`structure_units`**: the levels, grades, classes and groups themselves, of
  one kind; units of year-scoped kinds belong to one academic year.
- **`structure_unit_links`**: a unit sits under any number of units of
  lower-ranked tiers (a mixed class under two grades). Because links only run
  from a lower rank to a higher one, they cannot loop, and this is checked when
  linking and when ranks change. Tiers of equal rank are parallel (classes and
  houses). A persistent unit cannot sit under a year-scoped one, and a
  year-scoped unit can only sit under persistent units or units of its own year.

Units that are in use are archived (`status`), not deleted; deletion is only
for units with nothing below or attached.

## Subjects

`subjects` (name, optional code, description, category, active or inactive),
`subject_categories` (school-defined) and **`subject_offerings`**: a subject
taught at a unit (a level, grade or class), compulsory or elective, unique per
subject and unit. A subject exists independently of where it is taught, and is
not assumed to be taught everywhere. Future teacher assignments and student
subject enrolment should reference offerings. A subject in use is made inactive
instead of deleted, and cannot be offered somewhere new while inactive.

## Setup checklist and operational activation

`SchoolLifecycleService.checklist` returns items with `required`, `complete`
and a `detail` saying what is missing. A school cannot become operational while
any **required** item is incomplete, whoever asks.

| Item | Required | Complete when |
| --- | --- | --- |
| `primary_administrator_active` | yes | the primary administrator has taken up the school |
| `administrator_role_current` | yes | the administrator role holds every current school permission |
| `school_profile` | yes | profile confirmed and nothing required missing |
| `academic_year` | yes | a year is `ACTIVE` or `UPCOMING` |
| `academic_periods` | yes | every `ACTIVE`/`UPCOMING` year has a period, or the school does not use periods |
| `academic_structure` | yes | at least one tier and one active unit |
| `subjects` | no | at least one active subject (recommended, can wait) |

Opening is done by the school (`school.setup.complete`) or by the platform
(`POST /platform/schools/:id/operational`); each is audited as
`SCHOOL_STATUS_CHANGED` with the actor. An operational school can keep being
configured; the checklist is recalculated every time it is read and is not a
one-way gate once open.

## Permissions

| Permission | Allows |
| --- | --- |
| `school.settings.read` / `.manage` | view / change settings, logo |
| `school.academic.read` | view years, periods, structure, subjects |
| `school.calendar.manage` | years and periods |
| `school.structure.manage` | tiers, units, links |
| `school.subjects.manage` | subjects, categories, offerings |
| `school.setup.complete` | open the school |
| `school.history.read` | configuration history |

The administrator role holds all of them. The migration grants the new keys to
existing administrator roles. Platform roles grant nothing inside a school.

## Audit

`SCHOOL_PROFILE_UPDATED`, `ACADEMIC_YEAR_CHANGED`, `ACADEMIC_PERIOD_CHANGED`,
`STRUCTURE_CHANGED`, `SUBJECT_CHANGED`: each with the actor and
`metadata.action` (`created`, `updated`, `activated`, `archived`,
`unit_archived`...), the record's id and name, and for updates a `changes` map
of old and new values. A save that changes nothing records nothing. The events
are written in the same transaction as the change. Storage keys and hashes are
never recorded. `GET /schools/:id/configuration-history` lists them for
`school.history.read`.

## Known limits

- The registered school name can only be changed by editing the registration;
  there is no platform screen for it yet.
- Structure rank changes are by number, not drag and drop; there is no bulk
  creation or copying of a structure into the next academic year.
- Years are not tied to the school's time zone beyond being plain dates.
- Reading a school's configuration does not distinguish members' roles beyond
  the permissions above; there are no per-grade or per-class restrictions yet.
