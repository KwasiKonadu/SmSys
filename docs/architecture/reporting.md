# Reporting and dashboards

`apps/api/src/reporting` reads across the modules. It writes no business records.

| Part | File | Does |
| --- | --- | --- |
| Definitions | `reports/*.ts` | Metadata, permissions, filters, columns and one SQL query per report |
| Filters | `filters.ts` | The shared filter vocabulary |
| Engine | `reporting.service.ts` | Permissions, filter and ownership checks, teaching scope, sorting, paging, formatting |
| Dashboard | `dashboard.service.ts` | The school overview |
| Files | `report-exports.service.ts` | Reports through the data module's export service |

A module adds a report by giving `ReportingService.register` a definition. Fee reports are built on the fee
module's join of fees, payments and reversals; attendance uses its rule for which registers count; teaching scope
comes from the attendance and examination modules; setup status from the school checklist; missing scores from the
score sheets.

One run reads everything a result shows (rows, count, totals, notes, coverage) from one repeatable-read
transaction, so the figures agree. That includes the reports that call module services (the setup checklist and the
score sheets), which are handed the transaction. The dashboard, including its list of academic years, and file
generation do the same. Permissions and filter checks are made before it; they decide what may be read and are not
part of the figures.

## Access

Every request needs membership of the school and `school.profile.read`. Each report then needs **all** of its
permissions; opening the catalogue or the dashboard grants nothing. A dashboard section appears only with that
module's report permission. Exporting needs the report's permissions, `school.reports.export`, and the module's
export permission for fees, attendance and examinations. The migration gives existing school administrators
`school.reports.export` and `school.reports.operational.read`; no other role changes.

**Teaching scope.** Without `school.attendance.scope.all`, attendance reports cover only the classes the person
teaches; without `school.exams.scope.all`, examination reports cover only their subjects and classes. Finalized
overall results need the all-scope permission. A file made with a wider view than the person has at download time
is refused. Student and staff reports are school-wide, as before.

**Audit.** Export request, generation and download use the export service's events. Opening page 1 of a sensitive
report (marked S) records `REPORT_VIEWED` with the report and filter identifiers. Ordinary reports and the
dashboard record nothing. No report contents are stored in audit events.

## Catalogue

Filters: Y academic year, P period, U class or unit, Su subject, D department, E examination, Se session,
M payment method, St student, Sf staff, Dt date range, plus named status filters.

| Report (key) | Filters | Needs (`school.` omitted) |
| --- | --- | --- |
| student-directory | status, Y, U | students.read, students.reports.read |
| student-admissions | Dt (registration), status | students.read, students.reports.read |
| student-status | none | students.reports.read |
| enrollments | Y, U, enrolment status | enrollments.read, students.reports.read |
| enrollment-by-unit | Y, U | enrollments.read, students.reports.read |
| students-without-enrollment | Y | students.read, students.reports.read |
| progression-outcomes | Y, U | enrollments.read, students.reports.read |
| student-exits (S) | Dt (recorded), Y, U | enrollments.read, students.reports.read |
| student-demographics | status, Y, U | students.reports.read |
| staff-directory | status, D | staff.read, staff.reports.read |
| staff-status | D | staff.reports.read |
| staff-by-department | none | staff.reports.read |
| teaching-assignments | Y, U, Su, Sf, D, Dt (start) | teaching.read, staff.reports.read |
| teaching-coverage | Y, U, Su | teaching.read, staff.reports.read |
| fee-assignments | Y, U, St, payment status | fees.reports.read, fees.assignments.read |
| fee-outstanding | Y, U, St | as above |
| fee-unpaid | Y, U, payment status | as above |
| fee-paid | Y, U | as above |
| fee-payments | Dt (payment), M, Y, U, St, standing/reversed | fees.reports.read, fees.payments.read |
| fee-payments-by-method | Dt (payment), M, Y, U | fees.reports.read, fees.payments.read |
| fee-statement (S) | St (required), Y | fees.reports.read, assignments.read, payments.read |
| fee-reversals (S) | Dt (reversal), Y, U, St | fees.reports.read, payments.read, fees.history.read |
| attendance-daily | date (default today), U, Se | attendance.reports.read |
| attendance-by-class, -by-year, -by-session | Y, U, Se, Dt | attendance.reports.read |
| attendance-student-history | St (required), Y, Dt, status | attendance.reports.read, attendance.history.read |
| attendance-repeated-absences | Y, U, Se, Dt, minimum (3) | attendance.reports.read |
| attendance-unsubmitted | Y, U, Se, Dt | attendance.reports.read |
| attendance-corrections (S) | Y, U, Dt | attendance.reports.read, .history.read, .correct |
| exam-overview | Y, P | exams.reports.read |
| exam-results-by-class, -by-subject | Y, P, E, U, Su | exams.reports.read |
| exam-results | Y, P, E, U, Su, St, status | exams.reports.read, exams.history.read |
| exam-grade-distribution | Y, P, E, U, Su, status (default finalized) | exams.reports.read |
| exam-incomplete, exam-missing-scores | Y, P, E, U, Su | exams.reports.read |
| exam-overall-results | Y, P, E, U, St | exams.reports.read, .history.read, .scope.all |
| exam-corrections (S) | Y, P, E, U, Su | exams.reports.read, .history.read, .results.correct |
| procurement-requests, -status, -approvals, -value, -requesters | Dt (created), search, request status, priority, D, category, requester, level | procurement.requests.read **or** .approve **or** .reject |
| procurement-pending | as above without request status | as above |
| school-setup | none | reports.operational.read |
| academic-year-overview | Y | reports.operational.read |
| import-history | Dt (upload) | imports.read |
| export-history | Dt (request) | exports.manage |
| notification-deliveries | Dt (created) | notifications.history.read |

Procurement reports are the one place where any of several permissions will do (`alternatives` on the
definition), because approving or rejecting already opens every request. See [procurement](procurement.md).

Unsupported filters, another school's identifiers, a period or examination of another year and reversed date
ranges are refused. Filters default to everything ("All") unless noted. Lists are paged (50 a page, at most 200)
and sortable by any column.

## Calculations

| Figure | Definition |
| --- | --- |
| Student status | The permanent status on the student record. Never inferred from enrolments |
| Current enrolments | Enrolments with status Active in the selected years |
| Active, not enrolled | Students with status Active and no Active enrolment in those years |
| Selected years | The chosen year, else every active year (parallel calendars) |
| Assigned | Sum of fees not superseded, per currency |
| Paid | Payments without a reversal against those fees |
| Outstanding | Assigned minus paid |
| Unpaid / partly / paid | Paid is zero / below the fee / at least the fee |
| Attendance % | Present ÷ (present + absent), one decimal, submitted and reopened registers only. Excluded and unmarked entries are outside it; no figure when nothing counts; a missing register is nothing |
| Result averages | Finalized results only. Grades and totals are those stored with the result; a newer grading version changes nothing |
| Staff by department | Membership; a person in two departments counts in each, once in the total |
| Subjects without a teacher | Offered subjects of active classes, per year, with no open teaching assignment |

A missing value shows as a dash and reports note what is missing (gender, date of birth, registration date,
drafts left out, unfinalized results).

Current or historical: class and year on enrolment, fee, attendance and result reports are those recorded at the
time. Student and staff directories, balances and coverage are as things stand now.

## Dashboard

`GET /schools/:schoolId/dashboard?academicYearId=` returns only permitted sections, computed on request in one
transaction with the same queries as the reports. There is **no cache**, so there is nothing to invalidate;
`generatedAt` says when it was read.

## Dates and time zones

"Today" is the calendar date in the school's configured time zone (`school_profiles.time_zone`), daylight saving
included; never the server's or the browser's date. It is used by the dashboard's attendance figures and the daily
attendance report, and a file of that report keeps the day it was asked for. Register, payment and admission dates
are stored as dates and compared as such. Moments (`timestamptz`: uploads, export requests, deliveries,
progression, reversals, withdrawn charges) are filtered and shown by the school's date.

Every module uses the same rule: see [dates and time](business-dates.md).

## Missing scores

The report searches 25 examinations at a time, newest first (`examinationBatch`, 1 is the latest). The response's
`coverage` gives `complete`, the batch, the positions searched and the total matching; the screen warns whenever
it is not complete and links to the other batches. A file holds the batch on screen, and its name then says
which (`…-examinations-1-25-of-40-…`).

## Files

`POST /schools/:schoolId/reporting/reports/:key/exports` with `format` (CSV or XLSX), `filters`, `sort`,
`direction` and `columns` queues a job in the Stage 12 export service: same worker, private storage, formula
protection, row and size limits, expiry, and audit. Values are written by the same code as on screen. The older
CSV downloads of each module and the record exports under Import & export remain; they serve data taken away,
while report files mirror a report.

## Performance

No new indexes, materialized views or summary tables. One run each on a development laptop with PostgreSQL in Docker
(`test/reporting-performance.db-spec.ts`; `PERF_STUDENTS` sets the size):

| | 3,000 students, 360,000 attendance entries | 10,000 students, 1,200,000 entries |
| --- | --- | --- |
| Dashboard | 250 ms | 0.9–1.0 s |
| Attendance by class, whole year | 0.9 s | 7.0–7.4 s |
| Other large reports | under 150 ms | under 700 ms |
| Attendance register list | (before the fix: 0.6 s) | 91 ms (before: 5.9 s) |
| Student, fee and payment lists | under 50 ms | under 75 ms |
| Whole-school export | not remeasured | 31 s, 70 MiB, about 134 MiB more memory |

Single requests, one school, no concurrent users. Larger schools and concurrent load have not been measured;
whole-year attendance analyses are the first thing that will need attention.

## Limits

* A file holds at most `EXPORT_MAX_ROWS` rows and `EXPORT_MAX_BYTES`.
* A replacement payment shows its original only where one was named when it was recorded.
* Department and teaching coverage are the staff reports "by department" and "coverage", not separate reports.

Reports can be filtered by subject category where they can be filtered by subject area (examination and teaching
reports). Report files are generated in memory, within the limits above.
