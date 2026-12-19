# Dates and time

Three kinds of value, never converted into one another by accident:

| Kind | Stored as | Examples |
| --- | --- | --- |
| Calendar date | `date` | date of birth, enrolled on, attendance date, paid on, document expiry |
| Moment | `timestamptz`, UTC | created at, submitted at, reversed at, audit time, delivery attempts |
| Deadline | `timestamptz`, UTC | session and invitation expiry, export retention, retry times |

**"Today" is the date at the school** (`school-config/business-date.ts`): the school's configured time zone, or,
before it has settings, the default for its registration country. Daylight saving follows the zone's rules. The
browser's zone is never used; the school overview returns `today` for forms to default to.

It decides: the future-date checks on attendance and payments; default dates of enrolments, progression,
assignments, teaching assignments and payments; teacher scope (which assignments are current); exam eligibility
where no examination date is set; document expiry; "today" in reports, dashboards and import validation; and the
recipients of class-teacher notifications.

Before a school context exists (request validation of a date of birth) the latest date anywhere on Earth is
accepted, and the school's rule applies after.

**Changing a school's time zone** changes what "today" means from then on. Stored calendar dates are not
rewritten. Enrolment transitions keep the date they took effect (`effective_on`), recorded under the zone in force
then; rows that existed before that column were backfilled with the UTC date of the action.

Screens show moments in the school's zone, and in UTC (labelled) outside a school. Exports write moments as ISO
8601 UTC. Database check constraints on dates of birth use the server's UTC date.
