# Notifications and communication: design

A module inside the API. Business modules announce events; the notification module sends each one to fixed
recipients on every channel they can be reached by. There are no per-school rules, templates or preferences to set up.
No broker: PostgreSQL is the queue.

## Flow

1. **Announce.** A business module calls `announce(tx, events)` (`notifications/announce.ts`, a plain function, so no
   module depends on the notification module) inside its own transaction. This inserts
   `notification_events` rows (the outbox). If the business change rolls back, so does the event; if it commits, the
   event cannot be lost. `(school, dedupe key)` is unique, so a repeated announcement is ignored.
2. **Fan out** (worker). A pending event is locked (`FOR UPDATE SKIP LOCKED`), its fixed recipients are resolved,
   the built-in text rendered, and `notifications` (one per recipient) and `notification_deliveries`
   (one per channel) written, all in one transaction. In-app delivery is complete at this point.
3. **Deliver** (worker). A due delivery is claimed with a token and a lease, the provider is called **outside** any
   transaction, and the outcome is written only if the claim is still held. Each attempt is recorded.

The originating module decides that an event happened and which records it concerns. The notification module never
decides eligibility; it only finds the contacts of the people the event names for those records.

## Delivery lifecycle

`PENDING` → `PROCESSING` → `SENT` (provider accepted) | `RETRY_SCHEDULED` → `PROCESSING` | `FAILED`.
`DELIVERED` is used only when delivery is confirmed: in-app today, since no configured provider reports receipts.
`SKIPPED` records why nothing was sent: `NO_ADDRESS`, `OPTED_OUT`, `SCHOOL_SUSPENDED`, `NOT_ELIGIBLE`, `SUPERSEDED`, `CHANNEL_UNAVAILABLE`.
A way the recipient simply does not have (no account, no phone, no device) is not listed at all.
`CANCELLED` is a pending delivery withdrawn by an administrator.

- At most 5 attempts, waiting 1, 5, 30 and 120 minutes. A permanent provider refusal fails at once.
- A lease lasts 2 minutes; a delivery whose worker died is claimed again when it expires.
- Delivery is **at least once**: if a worker dies after a provider accepted a message and before recording it, it is
  sent again. The delivery id is passed to HTTP providers as `Idempotency-Key`.
- `FAILED` and `CHANNEL_UNAVAILABLE` deliveries can be retried by an authorised administrator.
- An event that cannot be fanned out is retried 5 times, then kept as `FAILED` and shown on the dashboard.

## Channels and providers

| Channel | Adapter | Configured by |
| --- | --- | --- |
| In-app | database | always available |
| Email | `http` (JSON POST) or none | `EMAIL_PROVIDER_URL`, `EMAIL_PROVIDER_TOKEN`, `EMAIL_FROM` |
| SMS | `http` (JSON POST) or none | `SMS_PROVIDER_URL`, `SMS_PROVIDER_TOKEN`, `SMS_FROM` |
| Push | Web Push (VAPID) or none | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `NOTIFICATION_ENCRYPTION_KEY` |

A channel with no provider is never reported as sent: its deliveries are `SKIPPED` as `CHANNEL_UNAVAILABLE`.

## Events and recipients

Fixed in `notifications/catalogue.ts`:

| Event | Goes to |
| --- | --- |
| `student.enrolled` | The email given for the student, otherwise the primary guardian (email only) |
| `fee.payment_received` | The primary guardian |
| `exam.results_finalized` | The primary guardian and the student; one message per student, when all their results are final |
| `student.suspended` | The primary guardian and the student |
| `school.*`, `staff.*` | **Mandatory** notices to the person or the school's administrators (below) |

Guardians and students without accounts can only receive email or SMS. Addresses are read when sending and are never
stored on the notification. The text is built in, with `{{variable}}` placeholders filled once; nothing is evaluated.
Email HTML is escaped, subjects cannot contain line breaks, SMS is flattened and capped.

## Contact preferences

Guardians, students and staff without accounts can opt out of email (unsubscribe link) and SMS (`STOP` reply):

| Recorded on | By | Lifted by |
| --- | --- | --- |
| The record and the address | The recipient's unsubscribe link | Nothing in the application |
| The phone number, in every school | An SMS `STOP` reply | Only a `START` reply from that phone |

A preference on a person covers every student they are linked to and no one else. One on an address covers that
inbox or phone, whoever's record holds it., with an insert-only history (source, actor, time).

**Precedence:** nothing is sent if a contact opt-out on the record or address says no.

**Mandatory notices** are the only ones that pass opt-outs and school suspension:
`school.status_changed` (to administrators), `staff.account_linked` and `school.registration_approved` (to the person
concerned). They go only to account holders, in-app and by email, never by SMS or push.

## Eligibility at sending time

Immediately before each provider call, and on every retry, the worker checks again that: the school is not
suspended; the announced fact still holds (payment not reversed, suspension not lifted); the recipient is still the one the
event names (still the primary guardian, still an administrator); and no opt-out says no. Otherwise the delivery is
`SKIPPED` with the reason and is not retried. An opt-out made while a provider call is already under way cannot
recall that message; it applies to every later attempt and message.

## In-app visibility

Only the mandatory notices reach an inbox, because only they go to account holders. They stay readable. The unread
count covers them. A push message already shown on a device cannot be withdrawn.

## Privacy and retention

Default texts carry no scores or grades. The suspension message states the reason given. Push endpoints and keys are encrypted at rest and limited to known
push services. Provider credentials exist only in the environment. Failure details are fixed categories and status
codes, never provider response bodies. After `NOTIFICATION_RETENTION_DAYS` (90) the text of email, SMS and push
deliveries is erased; metadata and in-app notifications are kept.
