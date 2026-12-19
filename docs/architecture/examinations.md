# Examinations, grading and results: design

Examinations reuse the existing academic year, period, class (unit), subject, subject-offering, enrolment and
teaching-assignment models. Nothing here duplicates students, classes, subjects or staff. Everything is per school: every
table carries `school_id` and its foreign keys are composite.

## Data model

| Table | Purpose |
| --- | --- |
| `assessment_categories` | School-named kinds of assessment (continuous assessment, class test, practical…). No universal list is built in. |
| `grading_systems`, `grading_versions`, `grade_bands` | A named grading system. Every change to its bands creates a new **immutable version**. A band is a lower bound (`min_score`), label, description, optional grade points and remark; a band runs up to the next band's lower bound, the top band to 100. So bands can neither overlap nor leave gaps. |
| `examinations` | A school-named examination or assessment period in an academic year (and optionally an academic period), with dates, a grading system and the policy for absences. States `DRAFT` → `ACTIVE` → `CLOSED`. |
| `examination_units`, `examination_subjects` | The classes or units (including grades, which cover the classes under them) and the subjects it applies to. No subjects chosen means every subject offered to the classes. |
| `exam_components`, `exam_component_subjects` | The examination's assessment components: name, category, maximum score, weight (percent), optional restriction to certain subjects. Different components for different subjects, or different examinations for different classes or periods, express "shared or differing" structures. |
| `exam_scores` | One row per component, subject and enrolment: state `ENTERED` (with a score), `ABSENT` or `EXEMPT`. **No row means not yet entered**; a missing score is never stored or treated as zero. Keeps the class the student was in. |
| `exam_results` | The calculated result per examination, subject and enrolment: total, grade (name, description, points, remark copied from the version used), the version id, the full calculation breakdown, the reasons it is incomplete, and the lifecycle with who and when. |
| `exam_overall_results` | The student's overall result in an examination (mean of subject totals), recorded when the last subject result of the student is finalized, with the grading version it was graded with. Changed only by a correction; never deleted. |
| `exam_result_corrections` | Insert-only history of corrections to finalized results: previous and new component state, previous and new total and grade (and the overall total and grade, with the grading version used, when an overall result existed), reason, who, when. |

## Rules

- **Structure**: component maximum is positive (≤ 1000, two decimals); weights are percentages. To activate an examination, for
  every subject in scope the applicable components' weights must total exactly 100, it needs at least one class, a grading
  system with a version, and no conflicting component names. After activation the structure is frozen.
- **Eligibility**: a student is eligible when their enrolment in the examination's year overlaps its dates (or the period's, or
  the year's) and the class they were in at the end of that window (history of class changes is read from placement
  transitions) is one of the examination's classes or lies under one, with a subject offering for the subject at that class
  or its parent units. Scores are only accepted for eligible combinations.
- **Score states and calculation**: a result's total is the weighted sum of `score / max × weight` over applicable components, a
  percentage from 0 to 100, rounded to two decimals. *Not yet entered* always makes the result **incomplete**. *Exempt* removes
  the component and re-scales the remaining weights. *Absent* follows the examination's policy: `ZERO` (counts as 0),
  `EXCLUDE` (as exempt) or `INCOMPLETE` (blocks the result). A result with no component left to score is incomplete.
  Incomplete results get no total or grade. The overall student result is the mean of subject totals, shown only when every
  subject in scope has a complete result.
- **Lifecycle** per (examination, subject, class): `INCOMPLETE` or `CALCULATED` → `UNDER_REVIEW` → `APPROVED` → `FINALIZED`.
  Any score change marks non-finalized results stale; stale results cannot be reviewed, approved or finalized until
  recalculated. A reviewer can return a result to `CALCULATED` with a reason. Finalizing re-derives each result and refuses if
  it differs from what was approved.
- **Finalized results** change only by a correction: a reason, an authorized permission, the original values retained, the
  result recalculated using the grading version it was finalized with. Triggers refuse any other change to finalized scores or
  results, and refuse deleting them, even from SQL.
- **Overall result grading history**: the overall result is the unweighted mean of the subject totals. When the last subject
  result of a student is finalized, the overall total and grade are recorded in `exam_overall_results` with the grading version
  current at that moment; it never changes with later grading versions. A correction recalculates the overall total and
  re-reads the grade with the version it was recorded with, and keeps the previous and new overall values in the correction
  history. Not-yet-final overall results are read with the latest version, as a recalculation would be. Results finalized before
  overall results were recorded have no row: their overall grade is read only with the one version all their subject results
  recorded, and no grade is shown when those results used different versions. Student history and the API state which of
  these applies (`gradingBasis`: `RECORDED`, `SUBJECT_RESULTS`, `UNKNOWN`, `CURRENT`).
- **Grading history**: results store the version used and a copy of the grade fields, so editing a grading system never
  alters a result already calculated; recalculation of a non-finalized result picks up the latest version.

## Access

`school.exams.*` permissions: `read`, `manage`, `grading.manage`, `scores.enter`, `results.review`, `results.approve`,
`results.finalize`, `results.correct`, `history.read`, `reports.read`, `export`, `scope.all`. The migration grants them to
existing `school_admin` roles only. Without `scope.all`, a person works only with the (class, subject) pairs their linked,
active staff record teaches through a teaching assignment naming an offering of that subject at the class or one of its
parent units, in force on the examination's reference date. A staff designation grants nothing. Out-of-scope items are
reported as not found.

## Audit

Configuration, grading changes, score entry, calculation, review, approval, finalization, correction and export are audited
in the same transaction as the change. Audit metadata holds identifiers and counts, not student names.

## Limits and decisions

- Scores are percentages on a 0 to 100 scale; bands cover that scale only.
- The overall student result is computed when read (never stored) as the unweighted mean of the subject totals.
- The lifecycle moves a whole class and subject sheet together; one incomplete or stale result holds the sheet back.
- A teaching assignment with no subject offering grants nothing for examinations. Assignments are read for the
  examination's reference date (the end of its window, but not later than today); lists use assignments not yet ended.
- Classes, years, periods and subjects that have examination records cannot be deleted (409); archive them instead.

## Not included

Portals, online examinations, timetabling, question banks, proctoring, analytics, fees, offline sync.
