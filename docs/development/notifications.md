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

1. Add it to `notifications/catalogue.ts` (audiences, variables, default text).
2. In the module that owns the fact, call `announce(tx, [...])` inside the transaction that makes the change, with a
   dedupe key that names the fact.

## API

Own (any signed-in user), under `/me/notifications`: list, `unread-count`, `:id/read`, `read-all`, `preferences`,
`push-subscriptions`.

School, under `/schools/:schoolId/notifications`:

| Permission | Routes |
| --- | --- |
| `school.notifications.read` | `catalogue`, `targets`, `templates` |
| `school.notifications.rules.manage` | `PUT rules/:eventType` |
| `school.notifications.config.manage` | `groups` |
| `school.notifications.templates.manage` | `PUT templates/:eventType/:channel`, `…/preview` |
| `school.notifications.history.read` | `activity`, `stats`, `deliveries/:id` |
| `school.notifications.retry` | `deliveries/:id/retry`, `…/cancel` |
| `school.notifications.preferences.manage` | `contacts`, `contacts/:kind/:id`, `…/history` |

Without sign-in: `GET /unsubscribe/:token`, `POST /unsubscribe`, `POST /unsubscribe/one-click?token=`, and
`POST /webhooks/sms` (shared secret). The last two skip the Origin check, as no browser calls them.

Screens: `/notifications` and `/notifications/preferences` for each person; `/schools/:id/notifications` (dashboard),
`rules`, `templates`, `history` and `history/:deliveryId` for the school.

## Troubleshooting

- Nothing is sent: the rule is off, the worker is off, or the channel is "not set up" on the dashboard.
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

For each, also check a suspended school sends nothing, a removed member receives nothing, and preferences hold. The
gateway must accept the request shape in `notifications/providers.ts`; most providers need a small adapter.
Account email (verification, reset, notices) uses the same email provider, is sent immediately, and is not queued,
retried or subject to notification preferences.

