# Modules and their dependencies

One NestJS API (`apps/api`), one Next.js web application (`apps/web`), browser tests (`apps/e2e`), PostgreSQL and
private S3-compatible storage. Every module also uses the database client; most record audit events.

| Module | Does | Builds on |
| --- | --- | --- |
| auth, users | accounts, sessions, login protection | audit |
| access | permissions, school context, the guards on every route | |
| registrations | school registration, review, invitations, members and roles | auth, schools |
| platform | platform administration | registrations, schools |
| schools | school status and setup checklist, standard roles | audit |
| school-config | settings, academic years, structure, subjects, the school's date | audit |
| students, staff | records, guardians, enrolment, progression, teaching assignments, documents | school-config |
| fees | configuration, charges, payments, reversals, receipts | school-config |
| procurement | catalogue, requests, approval workflow and decisions | school-config, staff |
| attendance, exams | registers; assessments, grading, results | school-config, access |
| notifications | events, rules, templates, deliveries, preferences | access, attendance, exams |
| data | imports and exports | the modules above |
| reporting | catalogue, dashboard, report files | attendance, exams, schools, data |
| storage, health | private object storage; liveness and readiness | |

Tenant isolation is enforced three times: the school guard (an active membership, else the school does not exist),
a `school_id` filter on every query, and composite foreign keys that make a cross-school reference impossible.
`test/tenant-isolation.db-spec.ts` calls every served route as an outsider.
