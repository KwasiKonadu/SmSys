# Browser tests

Playwright drives Chromium against the real, production-built web app and API
(`apps/e2e`). Run from the repository root, with `pnpm db:up` running:

```sh
pnpm test:browser                    # everything
pnpm test:browser -g "rejection"     # tests matching a name
pnpm test:browser --headed           # watch it
```

First time: `pnpm --filter e2e exec playwright install chromium`.

`apps/e2e/run.mjs` creates a database and a storage bucket of its own (the
development database is never connected to), applies the migrations, creates a
platform administrator with a random password, builds and starts the API and the
web app on free loopback ports, runs Playwright, and removes everything again,
also after a failure or ^C. Test data is unique per run, so nothing depends on
database state. Failure traces and screenshots are written to
`apps/e2e/test-results/` (ignored by git).

| File | Covers |
| --- | --- |
| `access-and-forms.spec.ts` | Anonymous and unauthorized access to every protected screen and API, sign-in and sign-up validation, loading and error feedback, navigation. |
| `journey.spec.ts` | One school from sign-up to suspension: draft, documents, submission, review and document decisions, return, resubmission, approval with an invited administrator, invitation, lifecycle, history, sign-out. |
| `approval-paths.spec.ts` | Appointing the registrant, accepting an invitation while signed in, re-inviting, rejection, duplicates, registering on a school's behalf. |
| `school-configuration.spec.ts` | A school administrator configuring a school: setup checklist, settings and logo, academic years and periods, structure, subjects, opening the school, history, and access by outsiders. See [school configuration](school-configuration.md). |
| `staff.spec.ts` | A school administrator running staff: registering incomplete profiles, search, filters and paging, departments and designations, account links, photograph and documents, teaching assignments by class and subject, earlier years as history, leaving and archiving, reports and CSV export, and access by outsiders. See [staff management](staff-management.md). |
| `fees.spec.ts` | A school administrator running student fees: fee groups for the school's own classes, bulk assignment with preview and confirmation, partial and full payments, printable receipts, reversal with a reason, fee correction, reports, exports, and access by outsiders. See [student fees](student-fees.md). |
| `attendance.spec.ts` | A school administrator taking attendance: statuses, sessions and days without school, opening a class register, individual and bulk marking, review and submission with an unmarked student, correction, reopening, student history, reports, CSV export, and access by outsiders. See [attendance](attendance.md). |
| `examinations.spec.ts` | A school administrator running an examination: a grading system and its band validation, an examination with weighted components that opens only when the weights total 100, score entry with a missing score left as not entered, calculation with an incomplete result and its reason, bulk exemption, review, approval, send-back and finalization, a correction with a reason, student result history, reports, CSV export, and access by outsiders. See [examinations](examinations.md). |
| `notifications.spec.ts` | A school administrator setting up notifications: rules and recipients, a template with a rejected variable, an absence reaching a guardian by email and the administrator in the app, the unread indicator, delivery history with a refused email retried, preferences, and access by outsiders. See [notifications](notifications.md). |
| `data.spec.ts` | A school administrator importing a spreadsheet: column mapping, a saved template, preview, a corrected value and a row left out, approval, the error report, cancellation, an unreadable file, and record and full-school exports downloaded. See [data import and export](data-import-export.md). |
| `students.spec.ts` | A school administrator running students: draft registration, search and filters, guardians shared between siblings, photograph and documents, annual enrolment and changing class, bulk progression with individual outcomes, archiving, reports and export, and access by outsiders. See [student management](student-management.md). |
| `styles.spec.ts` | The stylesheet is actually applied. |

Notes for writing tests: open pages with `open(page, path)` so forms are interactive before you type; use `alertOf(page)`, not `getByRole('alert')` (Next's
route announcer is also an alert); Next keeps previously visited pages in the
DOM, hidden, so prefer specific locators or `.locator('visible=true')`.
