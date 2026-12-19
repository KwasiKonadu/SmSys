# Student fees

Annual fees, payments, receipts and reversals. Code: `apps/api/src/fees/`. Screens:
`apps/web/src/app/(app)/schools/[schoolId]/fees/` and the fees panel on the student profile. It reads the
school's currency, years and class structure ([school configuration](school-configuration.md)) and enrolments
([student management](student-management.md)); it changes none of them.

## The rule that shapes everything

**A fee belongs to an annual enrolment, never to the student.** Nothing on `students`, `people` or `enrollments`
holds money (a test checks the columns). A new year's enrolment starts with no fee; earlier enrolments keep
theirs, and so do their payments, whatever happens to the student afterwards.

## Data model

| Table | Role | Changes |
| --- | --- | --- |
| `fee_configurations` | A fee: year, name, amount, currency | Amount and classes fixed once assigned; status and wording stay editable |
| `fee_configuration_units` | The school's own classes in the group | Follows the configuration's status through a composite key |
| `fee_payment_methods` | School-defined methods (defaults: Cash, Bank transfer, Mobile money, Other) | Switched off, never deleted |
| `fee_assignments` | The fee of one enrolment, **copied** at assignment: class, year name, description, amount, currency, date, who | Insert-only; one column, `superseded_at`, is set once by a correction |
| `fee_assignment_corrections` | Why an assignment was replaced or withdrawn, and by whom | Insert-only |
| `fee_payments` | Money received against an assignment | Insert-only |
| `fee_payment_reversals` | The undoing of one payment, with reason | Insert-only, one per payment |
| `fee_receipts` | Receipt of one payment, with everything it shows copied at issue | Insert-only |
| `fee_receipt_counters` | Last receipt number per school | Incremented inside the payment's transaction |

Money is `NUMERIC(14,2)` in the database, a `Decimal` in the server and a string in JSON. No float is used
for money anywhere, including the web app's display arithmetic (BigInt minor units).

### Integrity enforced by the database

- Every cross-table key includes `school_id`. A payment's key also names the enrolment its fee belongs to, so a
  payment cannot point at another enrolment's fee or another school's.
- One current fee per enrolment (partial unique index on assignments not yet superseded).
- A class is in at most one **active** fee group per year (partial unique index; the group's status is mirrored
  onto its class rows by a cascading composite key).
- Amounts are positive, currencies are three capital letters, reasons are not blank.
- The application's database role has **no UPDATE or DELETE** on payments, reversals, receipts, corrections and
  assignments (assignments allow updating `superseded_at` alone). Triggers refuse the same for any role,
  including the owner, as defence in depth. Audit events are already append-only for the application.
- Classes, years and enrolments that fees depend on cannot be deleted (409 from the service, restricted keys below it).

## Balances

There is no stored balance. For an assignment:

```
paid     = Σ payments that have no reversal
reversed = Σ payments that have a reversal
balance  = fee amount − paid
```

recomputed from the rows on every read and, for accepting money, inside the transaction that records it.
Status: **Paid in full** when paid ≥ fee; **Partly paid** when paid > 0; **Payments reversed** when nothing stands
paid but something was reversed; otherwise **Unpaid**; **Replaced** for a corrected assignment. Changes to the
student's record or class never move these.

## Concurrency

All fee writes run in the school's configuration transaction (the same per-school lock as enrolments), so for one
school they take turns. Inside it the balance is read afresh, so simultaneous payments can never exceed the fee,
a reversal and a payment cannot interleave, two reversals of one payment give one success, and receipt numbers
(`RCT-000001`, per school, from the counter row) are issued in order with no gap when a payment rolls back.

## Payments

Amount (positive, at most two decimals), date (not in the future, default today), a school method, optional
reference, payer and notes. Refused: wrong currency, a payment above the outstanding balance (**overpayment is
not supported**: no credit, wallet or advance accounting), a payment on a corrected assignment. Duplicates:

- an `idempotencyKey` makes a repeated request return the original payment;
- the same reference on the same method is refused while its first payment stands (after a reversal the
  reference may be used again for the replacement);
- an identical payment (fee, amount, date, method, no reference) within two minutes needs `confirmDuplicate`.

## Receipts

Issued with the payment in the same transaction. They copy the school's name and contact details, the student's
name and admission number, the year and the class at the time of payment, the fee description, amount, method,
date, reference, the balance after, and who issued it and when. Later edits to any of those never change a
receipt. A reversed payment's receipt stays, shows **REVERSED**, the reason and who reversed it, and its number is
never reused. The web receipt page prints cleanly (the school frame is hidden in print).

## Corrections and reversals

- **Reversal** needs a reason (5+ characters), keeps the payment and receipt, restores the balance, and is audited.
  A mistaken amount is corrected by reversing and recording a new payment.
- **Fee correction** (genuine assignment errors) needs a reason and a fee with no standing payments (reverse them
  first). The original is marked superseded and kept; a replacement (the fee for the enrolment's class now, or a
  named active fee that applies to it) or nothing (withdrawn) takes its place; who and why are recorded.

## Permissions

| Permission | Allows |
| --- | --- |
| `school.fees.configurations.read` / `.manage` | view / create and change fees and payment methods |
| `school.fees.assignments.read` / `.manage` | view assigned fees, balances and the bulk preview / assign, bulk assign, correct |
| `school.fees.payments.read` | payment history, one assignment's payments |
| `school.fees.payments.record` | record a payment (and issue its receipt) |
| `school.fees.payments.reverse` | reverse a payment |
| `school.fees.receipts.read` | view and print receipts |
| `school.fees.reports.read` | summary report |
| `school.fees.export` | CSV exports |
| `school.fees.history.read` | the financial audit trail |

Administrator roles receive all of them in the migration; other roles are untouched. Every route declares one,
and the web app only hides what the API would refuse.

## Audit

`FEE_CONFIGURATION_CHANGED`, `FEE_ASSIGNMENT_CHANGED`, `FEE_PAYMENT_RECORDED`, `FEE_RECEIPT_ISSUED`,
`FEE_PAYMENT_REVERSED`, `FEE_EXPORTED`: actor, action, record ids, amounts, currency and class, written in the
same transaction as the change (an audit failure rolls the money back). Payer names, notes and references are not
copied into the log.

## Not built (by design)

General ledger, discounts or scholarships, itemised fees, instalment plans, late penalties, gateway or bank
integration, overpayment credit, guardian portals. The fee assignment is the attachment point for later
adjustments (a discount would be another insert-only row against the same assignment); receipts and payments
reference it by key.
