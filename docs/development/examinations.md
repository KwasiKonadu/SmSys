# Examinations: working on it

Design: [architecture](../architecture/examinations.md).

## API (all under `/schools/:schoolId/exams`)

| Area | Routes |
| --- | --- |
| Categories and grading | `GET/POST categories`, `PATCH categories/:id`, `GET/POST grading-systems`, `GET/PATCH grading-systems/:id`, `POST grading-systems/:id/versions` |
| Examinations | `GET/POST examinations`, `GET/PATCH/DELETE examinations/:id`, `POST examinations/:id/activate`, `POST examinations/:id/close`, `POST examinations/:id/components`, `PATCH/DELETE examinations/:id/components/:componentId` |
| Scores | `GET examinations/:id/sheets`, `GET examinations/:id/sheet?subjectId&unitId`, `PUT examinations/:id/scores` |
| Results | `GET examinations/:id/results?subjectId&unitId`, `POST examinations/:id/results/{calculate,review,return,approve,finalize}`, `POST results/:resultId/corrections` |
| History and reports | `GET students/:studentId`, `GET reports/{results,summary,missing-scores}`, `GET export?kind=results\|summary` |

Errors follow the other modules: `400` with `"field: message"`, or with `code` and `problems` (`INVALID_SCORES`,
`INVALID_GRADE_BANDS`, `EXAM_STRUCTURE_INVALID`, `CORRECTION_INCOMPLETE`); `409` with a `code` (`EXAM_NOT_ACTIVE`,
`EXAM_CLOSED`, `EXAM_LOCKED`, `RESULTS_NOT_READY` (with `problems`), `RESULTS_CHANGED`, `RESULT_NOT_FINALIZED`,
`NO_CHANGE`). A sheet or result outside the caller's scope returns `404`.

## Screens

Examinations (list, new examination), Examination (components, open and close, score sheets with progress), Score
sheet (per-cell state and score, bulk apply, save), Results (calculate, review, approve, finalize, send back, correct),
Grading systems (bands, versions, categories), Student examination results (overall, components, corrections), and
Examination reports (class performance, distributions, missing scores, results, CSV), plus a link from a student's profile.

## Tests

- `apps/api/src/exams/exam-calculation.spec.ts`: the calculation rules (unit).
- `apps/api/test/exam.db-spec.ts`: configuration and grading versions, validation, eligibility, score states,
  calculation policies, lifecycle, corrections and database-level immutability, permission matrix, teacher scope,
  tenant isolation, concurrency, audit rollback, history, parallel calendars, reports and CSV.
- The "overall result grading history" group of `exam.db-spec.ts`: the overall result recorded at finalization with its version, unchanged by later grading versions, corrections, database immutability, and results finalized before overall results were recorded.
- `apps/api/test/exam-migration.db-spec.ts`: existing administrator roles gain the examination permissions only.
- `apps/e2e/tests/examinations.spec.ts`: the administrator workflow end to end and access by outsiders.

When a migration is regenerated, the hand-written tail (constraints, revokes, triggers, grants) must be appended again.
