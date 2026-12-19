# School onboarding: development guide

Design and rationale: [school onboarding](../architecture/school-onboarding.md).

## Adding a school (the usual way)

A platform administrator signs in, lands on **Schools** (`/platform`) and chooses **Onboard school**: school name, type,
phone, town and the administrator's name, email and phone. `POST /platform/schools` creates the registration as
approved, the school and its address, and the administrator's invitation, in one transaction. Send the administrator
the invitation link shown (once). They set a password, verify their email address and complete setup.

## School addresses

Every school has a unique slug. Its pages are at `/<slug>/...` and its sign-in page is `/<slug>/login`; old
`/schools/...` links redirect. The API accepts the slug wherever it takes `:schoolId`, and checks membership the same
way. The slug is not a secret: `GET /public/schools/:slug` shows the school's name and branding to anyone. It is made
from the name unless one is given, and only the platform can change it (`PATCH /platform/schools/:schoolId/slug`);
old links then stop working.

## Self-registration

Not offered in the screens, but not disabled: `/register` and `/registrations` still work by address, and submitted
registrations show on the platform's front page for review.

## Trying it locally

1. `pnpm db:up && pnpm db:deploy`, then create a platform administrator
   (`pnpm admin:bootstrap ...`, see [authentication](authentication.md)). Run
   the bootstrap again after upgrading: the `platform_admin` role gains the new
   permissions only then.
2. `pnpm dev`. A school representative goes to `/register`, creates an account,
   fills in the registration at `/registrations`, adds any documents (optional)
   and submits.
3. A platform administrator signs in and opens **Platform administration**
   (`/platform`): the dashboard, then `/platform/schools` for the queue. Open a
   registration, start the review, check identifiers and documents, then approve,
   return or reject.
4. When approving, choose the primary administrator. For a named person the
   page shows an invitation link **once**; pass it to them. They open it
   (`/invitation?token=...`), set a password, and sign in. The school then
   moves to *setup in progress*, and the platform marks it *operational*.

Use a throwaway database for experiments you want to discard, as the tests do.

## Endpoints

Same conventions as [authentication](authentication.md#endpoints). `:id` is a
registration id; `:schoolId` a school id.

**Registrant** (signed in, own registrations only; others get `404`):

| Method and path | Purpose |
| --- | --- |
| `POST /onboarding/accounts` | Public. `{ fullName, email, password }`. `409` if the email exists. Limited by `SIGNUPS_PER_HOUR`. |
| `POST /registrations` | Start a draft (`{}` or any details). |
| `GET /registrations`, `GET /registrations/:id` | Own registrations; detail includes `missing`, `requirements`, documents, identifiers. |
| `PATCH /registrations/:id` | Update details while `DRAFT` or `RETURNED`. Unknown fields are refused. |
| `POST /registrations/:id/submit` | `422` with `missing` when incomplete. |
| `POST /registrations/:id/documents?type=&fileName=` | Raw body (`application/pdf`, `image/png`, `image/jpeg`). |
| `GET /registrations/:id/documents/:documentId/content` | Download. |
| `DELETE /registrations/:id/documents/:documentId` | Remove (kept, marked). |
| `POST /invitations/inspect`, `/invitations/activate` | Public; `{ token }`, `{ token, password }`. |
| `POST /invitations/accept` | Signed in as the invited email; `{ token }`. |

**Platform** (platform permissions; `403` otherwise):

| Method and path | Permission |
| --- | --- |
| `GET /platform/dashboard` | `platform.dashboard.read` |
| `GET /platform/registrations?stage=&q=&country=&schoolType=&page=` | `platform.registrations.read` |
| `GET /platform/registrations/:id`, `/history`, `/documents/:documentId/content` | `platform.registrations.read` |
| `POST /platform/registrations`, `PATCH .../:id`, `POST .../:id/submit`, document upload and delete (same shapes as above) | `platform.registrations.manage` |
| `POST .../:id/start-review`, `.../identifiers/:identifierId/verify`, `.../documents/:documentId/review`, `.../return`, `.../reject` | `platform.registrations.review` |
| `POST .../:id/approve` | `platform.registrations.approve` |
| `POST /platform/schools/:schoolId/primary-administrator` | `platform.registrations.approve` |
| `POST /platform/schools/:schoolId/start-setup`, `/operational`, `/suspend`, `/reactivate` | `platform.schools.manage` |

Bodies for decisions: `return` and `reject` `{ reason }`; `approve`
`{ primaryAdministrator: { kind: "registrant" } | { kind: "person", fullName, email }, note? }`;
`suspend` `{ reason }`; document review `{ status, note? }` (note required for
`REJECTED`). Validation errors are `400` with `"path: message"` strings.
Invalid transitions are `409`, with `code: SETUP_INCOMPLETE` or a `blockers`
list where it helps.

## Frontend

| Route | Who | What |
| --- | --- | --- |
| `/register` | public | Create an account, then go to `/registrations`. |
| `/invitation?token=` | public | Take up an administrator invitation (new account, or accept while signed in). The token is removed from the address bar on load. |
| `/registrations`, `/registrations/:id` | signed in | The registrant's list; the draft editor (details, identifiers, documents), submission and returned-for-correction guidance. |
| `/platform` | platform | Dashboard: what needs attention, counts by stage, recent activity. |
| `/platform/schools` | platform | Search and filter (stage, type, country), paged. |
| `/platform/schools/new` | `manage` | Start a registration on a school's behalf. |
| `/platform/schools/:id` | platform | Decision actions, lifecycle, details, identifiers, documents with accept/reject, possible duplicates, submissions, history. |

Client components send `X-CSRF-Token` from `CsrfProvider` (set in the `(app)`
layout) through `src/lib/api-client.ts`. Buttons depend on the signed-in
person's permissions, only to avoid showing actions that cannot work; the API
decides.

## Adding a country, school type or document type

Edit `apps/api/src/registrations/registration-catalogue.ts`: the identifier
schemes (with the countries they apply to), required documents per country, and
the type lists. Mirror display names in `apps/web/src/lib/labels.ts`. No schema
change is needed.

## Tests

`registration.db-spec.ts` (drafts, validation, duplicates, documents, ownership),
`review.db-spec.ts` (review, decisions, approval, administrator appointment,
invitations, transactions), `school-lifecycle.db-spec.ts` (transitions,
suspension, platform permissions, search, history, tenant isolation), and
`src/registrations/registration-catalogue.spec.ts` (pure helpers and schemas).
