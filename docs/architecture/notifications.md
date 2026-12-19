# Notifications and communication: design

A module inside the API. Business modules announce events; the notification module decides, from each school's
rules, who is told and how. No broker: PostgreSQL is the queue.

## Flow

1. **Announce.** A business module calls `announce(tx, events)` (`notifications/announce.ts`, a plain function, so no
   module depends on the notification module) inside its own transaction. This inserts
   `notification_events` rows (the outbox). If the business change rolls back, so does the event; if it commits, the
   event cannot be lost. `(school, dedupe key)` is unique, so a repeated announcement is ignored.
2. **Fan out** (worker). A pending event is locked (`FOR UPDATE SKIP LOCKED`), matched with the school's rule,
   recipients are resolved, templates rendered, and `notifications` (one per recipient) and `notification_deliveries`
   (one per channel) written, all in one transaction. In-app delivery is complete at this point.
3. **Deliver** (worker). A due delivery is claimed with a token and a lease, the provider is called **outside** any
   transaction, and the outcome is written only if the claim is still held. Each attempt is recorded.

The originating module decides that an event happened and which records it concerns. The notification module never
decides eligibility; it only finds the contacts of the people a school's rule names for those records.

## Delivery lifecycle

`PENDING` → `PROCESSING` → `SENT` (provider accepted) | `RETRY_SCHEDULED` → `PROCESSING` | `FAILED`.
`DELIVERED` is used only when delivery is confirmed: in-app today, since no configured provider reports receipts.
`SKIPPED` records why nothing was sent: `NO_ADDRESS`, `NO_SUBSCRIPTION`, `PREFERENCE_OFF`, `OPTED_OUT`,
`SCHOOL_SUSPENDED`, `NOT_ELIGIBLE`, `SUPERSEDED`, `RULE_CHANGED`, `CHANNEL_UNAVAILABLE`.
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

## Events

Only events the application already has. `school.*` and `staff.*` are **mandatory**: always sent in-app (and by email
for school events) and not affected by rules or preferences. Every other event is configured by the school, and
nothing is sent to guardians or students until the school turns it on.

## Recipients

A rule lists audiences: guardians of the student (all, primary contacts, financial or educational responsibility),
the student, the teachers of the class, members holding a school role, a school-defined recipient group, or named
members. Each event allows only the audiences that make sense for it. A member must be active and hold the read
permission of the originating module, so a notification never shows someone what that module would not. Contacts
without accounts (guardians, students, unlinked staff) can only receive email or SMS. Addresses are read when
sending and are never stored on the notification.

## Templates

One per school, event and channel, with immutable versions. Text with `{{variable}}` placeholders only, limited to
the variables of the event; nothing is evaluated. Email HTML is escaped, subjects cannot contain line breaks, SMS is
flattened and capped. Each delivery keeps its rendered text and the template version used, so later edits change
nothing already created. Built-in defaults apply where a school has no active template.

## Contact preferences

Guardians, students and staff without accounts have email and SMS preferences of their own, per school:

| Recorded on | By | Lifted by |
| --- | --- | --- |
| The person or staff record | An administrator | An administrator |
| The record and the address | The recipient's unsubscribe link | An administrator, confirming consent with a note |
| The phone number, in every school | An SMS `STOP` reply | Only a `START` reply from that phone |

A preference on a person covers every student they are linked to and no one else. One on an address covers that
inbox or phone, whoever's record holds it. The current state and an insert-only history (source, actor, time) are
kept. School rules and templates never touch either.

**Precedence:** nothing is sent if *any* applicable choice says no: the account's own preference, or a contact
opt-out on the record or address. A "yes" in one never overrides a "no" in another. An unsubscribe link sent to an
account holder turns off email in that account's preferences, which they can turn back on.

**Mandatory notices** are the only ones that pass preferences, opt-outs and school suspension:
`school.status_changed` (to administrators), `staff.account_linked` and `school.registration_approved` (to the person
concerned). They go only to account holders, in-app and by email, never by SMS or push.

## Eligibility at sending time

Immediately before each provider call, and on every retry, the worker checks again that: the school is not
suspended; the announced fact still holds (absence not corrected, fee not superseded, payment not reversed, results
not returned); the rule still includes the channel; the recipient is still named by it (guardian link, membership,
account, permission and class or subject scope); and no preference or opt-out says no. Otherwise the delivery is
`SKIPPED` with the reason and is not retried. A preference changed while a provider call is already under way cannot
recall that message; it applies to every later attempt and message.

## In-app visibility

Notifications are kept, but their title and text are shown only while the reader may still see the source records
(permission and scope; ordinary ones not while the school is suspended). Otherwise only category, school and time
are returned. The unread count counts them without revealing anything. A push message already shown on a device
cannot be withdrawn.

## Privacy and retention

Default texts carry no scores, grades or reasons. Push endpoints and keys are encrypted at rest and limited to known
push services. Provider credentials exist only in the environment. Failure details are fixed categories and status
codes, never provider response bodies. After `NOTIFICATION_RETENTION_DAYS` (90) the text of email, SMS and push
deliveries is erased; metadata and in-app notifications are kept.
