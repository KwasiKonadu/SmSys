# Procurement

A school's own staff asking for things the school should get. So far this is the database foundation only: there
are no endpoints or screens. It is not ordering from a supplier or marketplace, and not a student shop.

## Records

| Table | Holds |
| --- | --- |
| `procurement_categories`, `procurement_items` | the school's catalogue; entries are made inactive rather than deleted once used |
| `procurement_requests` | requester (staff record and account), department, date needed, priority, reason, currency, status, progress |
| `procurement_request_lines` | description, unit and quantity as worded at the time, optional catalogue item, specifications, estimated unit cost |
| `procurement_request_counters` | the last reference number given out in each school |
| `procurement_workflow_versions`, `_levels` | the approval levels in order |
| `procurement_decisions` | one approval or rejection per level, insert-only |

Estimated costs are in the school's currency as it was when the draft was made (`procurement_requests.currency`).

## Life of a request

`DRAFT → SUBMITTED → APPROVED | REJECTED`, and `CANCELLED` from a draft or a submitted request. A submitted
request stays `SUBMITTED` while `current_level` moves up. There is no return for revision.

## Rules the database holds

Triggers, so that they hold whichever code writes (`20270103090000_procurement`, with approval changed to follow
permissions by `20270104090000_procurement_permission_approval`):

- A request is created as a draft, by an active staff member for themselves, and is given the next number.
- Submission needs a line, the active workflow and at least one eligible approver who is not the requester.
- A decision is made at the current level, by an eligible member who is not the requester. A rejection needs a comment.
- A request only advances or closes as its decisions allow. Closed requests, submitted content and lines are frozen.
- An activated workflow version never changes. A pending request stays on the version it was submitted under.
- Requests are never deleted; decisions cannot be updated or deleted.

## Who may approve

Permission alone decides it. Any active member of the school holding `requests.approve` may approve a request at
whatever level it has reached; rejecting needs `requests.reject`. Nobody is named at a level, the same person may
approve several levels of one request, and nobody decides their own. A level is therefore a step, not a particular
person: a school that wants different people at each step cannot express that here.

This is defined once, in `procurement_eligible_approvers(school, permission)`: an active membership open to the
person, an active account, and the permission through any of their roles. It is read at the moment of deciding, so
a newly granted member can act on requests already waiting, and a withdrawn one cannot.

## For the services

- Do every write through `SchoolConfigService.write`, which locks the school, and record the audit event in the
  same transaction (`PROCUREMENT_*`).
- After a decision, move the request in the same transaction: the decision alone does not change its status.
- The triggers are a backstop with terse messages. Check the same conditions first and answer with a proper error.
- Submission does not check that somebody can reject. If nobody other than the requester may approve any longer, the
  request waits until someone is given the permission, or the requester cancels it.

## Permissions

`school.procurement.` followed by `requests.create`, `requests.read_own`, `requests.read`, `requests.review`,
`requests.approve`, `requests.reject`, `catalogue.read`, `catalogue.manage` or `workflows.manage`. Administrators
hold all of them, so any administrator may decide any level of another person's request.

## Supply catalogue

`apps/api/src/procurement/`, under `/schools/:schoolId/procurement`. Reading needs `catalogue.read`, every change
`catalogue.manage`.

| Route | Does |
| --- | --- |
| `GET/POST categories`, `PATCH/DELETE categories/:id` | list (`search`, `status`), add, rename, activate or deactivate, delete when empty |
| `GET/POST items`, `GET/PATCH/DELETE items/:id` | list (`search`, `categoryId`, `status`, paged), add, view, change, delete when no request refers to it |
| `GET/PUT/DELETE items/:id/image` | PNG or JPEG up to 1 MiB, kept in object storage and checked against its hash on reading |
| `GET units` | common units and those the school already uses |

- Names are unique in a school, ignoring case, spacing and punctuation.
- An inactive category takes no new item and none moved into it; the API says so and a trigger enforces it
  (`20270105090000_procurement_catalogue`). Its items are not touched and can still be edited or moved out.
- A new item needs a category. The column stays nullable for rows made before there was a screen.
- A unit is free text. A spelling the school already uses is kept, so "Box" and "box" do not both appear.
- Changes are audited as `PROCUREMENT_CATALOGUE_CHANGED` with the action and record ids, and appear in the
  school's configuration history. Pictures are part of the full school export.

## Requests

Under `/schools/:schoolId/procurement`. Changes need `requests.create` and reach only the caller's own draft.

| Route | Does |
| --- | --- |
| `GET request-options` | whether the caller may raise a request, their departments and the items that can be chosen (`requests.create`) |
| `GET requests` | the caller's own (`requests.read_own`) |
| `GET requests/:id` | the caller's own, or any request of the school, drafts included, with `requests.read`, `requests.approve` or `requests.reject` |
| `GET school-requests` | every request of the school (`requests.read`, `requests.approve` or `requests.reject`) |
| `POST requests`, `PATCH requests/:id` | start a draft, change its details |
| `POST requests/:id/lines`, `PATCH`/`DELETE requests/:id/lines/:lineId` | manage lines |
| `POST requests/:id/cancel`, `POST requests/:id/submit` | close a draft or a blocked request, send a draft for approval |
| `POST requests/:id/approve`, `/reject` | decide the current level (`requests.approve`, `requests.reject`) |

- A requester is an active member, with an active account and an active, unarchived staff record linked to it.
  Cancelling does not need the staff record to still be active.
- Every change to a draft names the `updatedAt` it was made from; an older one is refused (`STALE_UPDATE`).
- An item can be chosen only when it and its category are active. A line copies its name and unit when chosen.
- References are `PR-0001` onwards per school, given at draft creation. The request date is when it was created.
- Estimates: line total is quantity times unit cost, rounded half up to cents; the total sums the lines that
  have one. Limits: 100 lines, quantity up to 1,000,000, unit cost up to 100,000,000.
- Submission is refused with `NO_LINES`, `ITEM_UNAVAILABLE` (with `lineIds`), `NO_ACTIVE_WORKFLOW`,
  `NO_INDEPENDENT_APPROVER`, or a field error for the department or date. The department, catalogue and
  account rules are also held by a trigger (`20270106090000_procurement_submission`).

## Approval workflow

Under `approval-workflow`, all needing `workflows.manage`: `GET` (active, draft and previous versions),
`PUT draft` (`{ levels, basedOn }`, 1 to 10 names in order), `DELETE draft`, `POST draft/activate`.

There is one draft at a time. Saving replaces it under a new id, so an edit from an older copy is refused.
Activating seals it; a change after that is a new version. An old version cannot be reactivated. A school has no
workflow until it makes one, and until then submission is refused.

## Deciding

- A decision names the level it is for. If the request has moved on, it is refused (`LEVEL_ALREADY_DECIDED`).
- Decisions, cancellation, submission and activation all take the school's lock, so they happen in turn.
  Permission, membership, account and email verification are asked again inside that transaction.
- `requests.reject` includes sight of every request. It does not allow approval, nor `requests.approve` rejection.
- When nobody but the requester may approve, the request is shown as blocked and left as it is. The requester may
  cancel it and raise another.
- A requester cannot withdraw a submitted request otherwise. Cancellation asks again, under the school's lock, whether
  anyone else may approve (`REQUEST_CAN_BE_APPROVED` if so). The service enforces this; the database does not.
- That check also waits for access being granted at the same moment (`access/access-grant-lock.ts`). Giving or
  restoring a role, taking up an invitation, reactivating a membership or account, and verifying an address hold a
  per-school advisory lock shared; the cancellation holds it exclusively. Anything new that can make a person able to
  approve must do the same. Changes made directly in the database are not covered.
- `requests.review` is held by the Procurement approver role and grants nothing by itself.

## Notifications

| Event | Sent to |
| --- | --- |
| `procurement.awaiting_approval`, at submission and each new level | everyone who may approve or reject, except the requester, once each |
| `procurement.cancelled`, when a submitted request is cancelled | those who decided on it or were told it was waiting, and may still open it |
| `procurement.level_approved` | the requester |
| `procurement.approved`, `procurement.rejected` | the requester |

One per request, event and level. A waiting notice is withdrawn if the level is decided or the request cancelled
before it goes out.

- Events hold ids only. The requester's name, the items, the actor and any reason are read when the message is made
  (`procurement/notification-content.ts`). SMS and push say only the reference and what happened.
- Only someone who may open the request at that moment is told, asked again before each delivery. A message already
  in the inbox is blanked, and loses its link, once its reader may no longer open the request. An email already sent
  cannot be recalled.
- The delivery log hides a procurement message's text from someone who may not see every request.

## Tracking and history

- `GET requests` (own) and `GET school-requests` (all) take `search` (number, item, reason; and person for all),
  `status` (including `BLOCKED`), `priority`, `departmentId`, `createdFrom`, `createdTo` (the school's days), `sort`
  (`created` or `activity`), `order`, `page`, `pageSize`. The database does the filtering and paging.
- Blocked is not a status. It is a submitted request that nobody but the requester may approve, worked out when asked.
- `GET requests/:id` includes `history`, read from the audit log (`procurement/history.ts`). There is no second
  history table: every change already writes an audit event in its transaction, and the application cannot alter one.
- A cancellation may give a reason, kept in that audit event.
- `GET requests/:id/notifications` lists what was sent and how it fared. It needs
  `school.notifications.history.read` and sight of the request.

## Dashboard, reports and exports

`GET /schools/:schoolId/procurement/dashboard` and six reports (`reporting/reports/procurement.ts`), registered
with the reporting engine like any module's. No permission, table or index was added.

- Someone who may see every request (read, approve or reject) sees the school's dashboard and may open the
  reports. Someone with only `requests.read_own` gets a dashboard of their own requests and no report. Exporting
  also needs `school.reports.export`.
- The dashboard and the reports are built on one query, so the same filters give the same figures. Dates filter
  by the day a request was created, in the school's time zone.
- With a category chosen, a request matches if it has a line in it, and estimated values count only those lines.
  A line's category is its catalogue item's category now; other lines are "Not in catalogue".
- "Submitted at any time" is every request with a submission date, whatever became of it.
- Time to decide runs from submission for level 1, and from the previous level's approval after that.
- Level names come from each request's own workflow version. The dashboard groups levels by position and lists
  the names found there.
- Blocked is worked out by the rule above. When a request became blocked is not recorded.
- Amounts are exact decimals, rounded per line as on the request, and kept apart by currency. They are estimates,
  never expenditure.

## Performance

`test/procurement-performance.db-spec.ts` stages a school and times it (`PERF_REQUESTS`, default 2,000). One run
each on a development laptop with PostgreSQL in Docker; three lines per request, one school, one user at a time.

| | 10,000 requests | 50,000 requests (150,000 lines, 250,000 audit events) |
| --- | --- | --- |
| Request lists, search and filters | under 65 ms | under 205 ms |
| One request with its history; its messages | about 20 ms | about 20 ms |
| Notification inbox | 81 ms | about 360 ms |
| Dashboard, school | 260 ms | 1.3-1.4 s |
| Reports, first page | 50-440 ms | 0.1-2.9 s (estimated value slowest) |
| Export of every request | not recorded | CSV 1.5 s, +226 MiB memory; XLSX 2.4 s |

No index was added. Report files are built in memory and limited by `EXPORT_MAX_ROWS` (100,000): a school with
more decisions or requests than that must narrow the dates before exporting. Concurrent load is not measured.

## Verification

`test/procurement-acceptance.db-spec.ts` checks every procurement route against each permission on its own and
against another school's identifiers. `requests.review` is defined and held by two standard roles but opens
nothing: approving and rejecting replaced it.
