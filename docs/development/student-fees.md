# Student fees: working on it

Design: [architecture](../architecture/student-fees.md).

## API (all under `/schools/:schoolId/fees`)

| Area | Routes |
| --- | --- |
| Configuration | `GET/POST configurations`, `GET/PATCH configurations/:id`, `GET/POST payment-methods`, `PATCH payment-methods/:id` |
| Assignment | `POST enrollments/:enrollmentId/assign`, `GET assignments`, `GET assignments/preview`, `POST assignments/bulk`, `POST assignments/:id/correct`, `GET students/:studentId` |
| Payments | `GET assignments/:id` (with payments), `POST assignments/:id/payments`, `GET payments`, `GET payments/:id`, `POST payments/:id/reverse` |
| Receipts | `GET payments/:id/receipt`, `GET receipts/:id` |
| Reports | `GET reports/summary`, `GET export?kind=assignments\|payments`, `GET history` |

Fixed names (`preview`, `bulk`) are declared before `:id`. Errors follow the other modules: `400` with
`"field: message"`, `409` with a `code` (`FEE_UNIT_CONFLICT`, `FEE_CONFIGURATION_ASSIGNED`, `FEE_ALREADY_ASSIGNED`,
`NO_APPLICABLE_FEE`, `OVERPAYMENT`, `DUPLICATE_PAYMENT_REFERENCE`, `POSSIBLE_DUPLICATE_PAYMENT`,
`PAYMENT_ALREADY_REVERSED`, `FEE_HAS_PAYMENTS`, `FEE_ALREADY_CORRECTED`, `STALE_UPDATE`). A bulk assignment that
cannot proceed returns `400 FEE_ASSIGNMENT_INVALID` with `problems[]` and assigns nothing.

Amounts go in as strings or numbers with at most two decimals and come out as strings (`"1500.00"`).

## Screens

Fees (configurations by year, year at a glance, payment methods), New fee / Edit fee, Assign fees (preview,
choose, review, confirm), Payments (filters, export), Receipt (printable), Fee reports, and the **Fees** panel on a
student's profile (assign, record payment, reverse, correct, receipts).

## Tests

- `apps/api/test/fee.db-spec.ts`: configuration, assignment (snapshots, bulk, atomicity, concurrency), corrections,
  payments (exact decimals, overpayment, duplicates, concurrency), receipts (numbering, contents, immutability),
  reversals (concurrency, rollback, replacement), database immutability and integrity, a permission matrix over
  every route, tenant isolation, audit attribution, reports and CSV.
- `apps/api/test/fee-migration.db-spec.ts`: existing administrator roles gain the fee permissions and every school the
  default payment methods; other roles are untouched.
- `apps/e2e/tests/fees.spec.ts`: the administrator's workflows in the browser.

When a migration is regenerated, the hand-written tail (constraints, revokes, triggers, seeds) must be appended again.
