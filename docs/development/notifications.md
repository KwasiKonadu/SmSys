# Notifications: API, screens and tests

Design and delivery lifecycle: [architecture/notifications.md](../architecture/notifications.md).

## Setting up providers

All optional; see `apps/api/.env.example`. Email and SMS go to a gateway that accepts a JSON `POST`
(`{from,to,subject,text,html}` for email, `{from,to,message}` for SMS) with `Authorization: Bearer` and
`Idempotency-Key` headers, answering 2xx with an optional `{ "id": "…" }`. 408, 425, 429 and 5xx are retried; other
errors are permanent. A vendor with another request format needs its own `ChannelProvider` in `providers.ts`.
Before enabling email, pass `unsubscribeUrl` (sent with each ordinary email) to the vendor as `List-Unsubscribe`
with `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. Links use the first `WEB_ORIGIN`, which must be the public
address. For SMS opt-outs set `SMS_INBOUND_SECRET` and have the gateway `POST /api/webhooks/sms` with
`Authorization: Bearer <secret>` and `{ "from": "+233…", "text": "STOP", "id": "…" }`; without it no "Reply STOP"
footer is added, and STOP is only honoured if the vendor handles it itself.

Push needs a VAPID key pair and `NOTIFICATION_ENCRYPTION_KEY`; changing that key makes stored subscriptions unusable.

## Announcing a new event

Messages are fixed: who receives each, and the wording, are in `notifications/catalogue.ts`. Nothing is set per school.
Today: enrolment (the student's email, else the primary guardian), a fee payment (primary guardian), finalized results
(primary guardian and student; one message per student when all their results are final) and a suspension (primary
guardian and student), plus the account and school notices.

1. Add it to `notifications/catalogue.ts` (audiences, variables, text). A new kind of recipient is added in
   `EligibilityService.recipients`.
2. In the module that owns the fact, call `announce(tx, [...])` inside the transaction that makes the change, with a
   dedupe key that names the fact.

## API

Own (any signed-in user), under `/me/notifications`: list, `unread-count`, `:id/read`, `read-all`,
`push-subscriptions`.

School, under `/schools/:schoolId/notifications`:

| Permission | Routes |
| --- | --- |
| `school.notifications.history.read` | `activity`, `stats`, `deliveries/:id` |
| `school.notifications.retry` | `deliveries/:id/retry`, `…/cancel` |

Without sign-in: `GET /unsubscribe/:token`, `POST /unsubscribe`, `POST /unsubscribe/one-click?token=`, and
`POST /webhooks/sms` (shared secret). The last two skip the Origin check, as no browser calls them.

Screens: `/notifications` and `/notifications/preferences` (devices) for each person; `/schools/:id/notifications`
(the fixed messages and delivery counts), `history` and `history/:deliveryId` for the school.
Suspensions are made on the student's page (`/students/:id/suspensions`, `school.students.manage`).

## Troubleshooting

- Nothing is sent: the worker is off, the channel is "not set up" on the overview, or the guardian has no address.
  A student with no primary guardian (and no email of their own) has nobody to tell.
- "event(s) could not be processed": `notification_events` rows with status `FAILED`; `last_error` names the error
  class. After fixing the cause, an operator sets them back to `PENDING` with `attempts = 0`.

## Tests

`src/notifications/*.spec.ts` (rendering, providers), `test/notification.db-spec.ts`, assertions in the other module
specs that their events are announced, and `apps/e2e/tests/notifications.spec.ts` (email through a stand-in gateway
started by the runner). No real provider or credential is used.

## Enabling a real provider

Delivery is off in every environment until these are set, and none has been tested with a real provider.

| Channel | Needs | Test in staging, with your own recipients |
| --- | --- | --- |
| Email | `EMAIL_PROVIDER_URL` (HTTPS JSON gateway), `EMAIL_PROVIDER_TOKEN`, `EMAIL_FROM` on a domain with SPF, DKIM and DMARC | verification, password reset, a school notice, one-click unsubscribe, bounce, provider outage and retry |
| SMS | `SMS_PROVIDER_URL`, `SMS_PROVIDER_TOKEN`, `SMS_FROM`, `SMS_INBOUND_SECRET` set in the gateway | delivery, STOP, START |
| Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `NOTIFICATION_ENCRYPTION_KEY` | subscribe, receive, expired subscription |

For each, also check a suspended school sends nothing, a guardian who opted out receives nothing. The
gateway must accept the request shape in `notifications/providers.ts`; most providers need a small adapter.
Account email (verification, reset, notices) uses the same email provider, is sent immediately, and is not queued or retried.

