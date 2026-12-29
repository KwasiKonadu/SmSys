import { ProcurementPermissions as P } from '../../access/permissions/procurement.permissions.js';
import { Prisma } from '../../generated/prisma/client.js';
import { someApprovers } from '../../procurement/request-support.js';
import type { ReportFilters } from '../filters.js';
import { and, between, eqEnum, eqId, localDay, personName, sql } from '../sql.js';
import { col, type Metric, type ReportContext, type ReportDefinition } from '../types.js';

/**
 * Procurement reports and the figures of the procurement dashboard. Both are built on `requests()`, so a total
 * and the rows behind it cannot disagree. Every amount is an estimate made on a request: nothing here is money
 * spent, owed or paid.
 */

/** Which requests to look at. `own` limits them to one account's, for someone who may see only their own. */
export interface Matching {
  schoolId: string;
  timeZone: string;
  /** Up to two people who may approve, which is what decides whether a waiting request is blocked. */
  approvers: string[];
  filters: ReportFilters;
  own?: string;
}

export const matchingOf = async (ctx: ReportContext, filters: ReportFilters, own?: string): Promise<Matching> => ({
  schoolId: ctx.schoolId,
  timeZone: ctx.timeZone,
  approvers: await someApprovers(ctx.db, ctx.schoolId),
  filters,
  own,
});

/** Waiting, with nobody but the requester able to approve: the rule of `isBlocked`, in SQL. */
const blockedSql = (approvers: string[]) =>
  approvers.length > 1 ? sql`false` : approvers.length === 1 ? sql`(r.status = 'SUBMITTED' AND r.requester_user_id = ${approvers[0]}::uuid)` : sql`(r.status = 'SUBMITTED')`;

const REQUESTER = personName('s');
export const REFERENCE = sql`('PR-' || lpad(r.number::text, greatest(4, length(r.number::text)), '0'))`;

const contains = (column: Prisma.Sql, text: string) => sql`strpos(lower(${column}), lower(${text})) > 0`;

/** Lines in the chosen category, or every line. */
const inChosenCategory = (schoolId: string, categoryId: string | undefined) =>
  categoryId
    ? sql`l.item_id IN (SELECT i.id FROM procurement_items i WHERE i.school_id = ${schoolId}::uuid AND i.category_id = ${categoryId}::uuid)`
    : sql`true`;

const statusIs = (value: string | undefined, blocked: Prisma.Sql) =>
  value === undefined ? sql`true`
  : value === 'BLOCKED' ? blocked
  : value === 'EVER_SUBMITTED' ? sql`r.submitted_at IS NOT NULL`
  : eqEnum(sql`r.status`, value);

/**
 * One row per matching request. With a category chosen, a request matches when it has a line in it, and its
 * estimated total counts only those lines.
 */
export function requests(m: Matching): Prisma.Sql {
  const { schoolId, filters: f } = m;
  const blocked = blockedSql(m.approvers);
  const lines = sql`l.school_id = r.school_id AND l.request_id = r.id AND ${inChosenCategory(schoolId, f.procurementCategoryId)}`;
  const search = f.search
    ? sql`(${contains(REFERENCE, f.search)} OR ${contains(sql`r.reason`, f.search)} OR ${contains(REQUESTER, f.search)}
        OR EXISTS (SELECT 1 FROM procurement_request_lines x WHERE x.school_id = r.school_id AND x.request_id = r.id AND ${contains(sql`x.description`, f.search)}))`
    : sql`true`;
  const where = and(
    sql`r.school_id = ${schoolId}::uuid`,
    m.own ? sql`r.requester_user_id = ${m.own}::uuid` : sql`true`,
    between(localDay(sql`r.created_at`, m.timeZone), f.from, f.to),
    statusIs(f.requestStatus, blocked),
    eqEnum(sql`r.priority`, f.priority),
    eqId(sql`r.department_id`, f.departmentId),
    eqId(sql`r.requester_staff_id`, f.requesterId),
    f.approvalLevel ? sql`r.current_level = ${f.approvalLevel}` : sql`true`,
    f.procurementCategoryId ? sql`EXISTS (SELECT 1 FROM procurement_request_lines l WHERE ${lines})` : sql`true`,
    search,
  );
  return sql`SELECT r.id, r.number, ${REFERENCE} AS reference, r.status::text AS status, r.priority::text AS priority, r.currency,
      r.requester_staff_id, r.requester_user_id, ${REQUESTER} AS requester, r.department_id, d.name AS department,
      r.created_at, r.submitted_at, r.decided_at, r.cancelled_at, r.updated_at, r.current_level,
      (SELECT w.name FROM procurement_workflow_levels w WHERE w.school_id = r.school_id AND w.version_id = r.workflow_version_id AND w.position = r.current_level) AS level_name,
      (SELECT COUNT(*) FROM procurement_workflow_levels w WHERE w.school_id = r.school_id AND w.version_id = r.workflow_version_id)::int AS level_count,
      ${blocked} AS blocked,
      (SELECT SUM(ROUND(l.estimated_unit_cost * l.quantity, 2)) FROM procurement_request_lines l WHERE ${lines}) AS total
    FROM procurement_requests r
    JOIN staff s ON s.school_id = r.school_id AND s.id = r.requester_staff_id
    LEFT JOIN staff_departments d ON d.school_id = r.school_id AND d.id = r.department_id
    WHERE ${where}`;
}

/** The status in the words the procurement screens use. A blocked request is still awaiting approval. */
const STATUS_LABEL = sql`CASE WHEN q.blocked THEN 'Blocked' ELSE CASE q.status WHEN 'DRAFT' THEN 'Draft' WHEN 'SUBMITTED' THEN 'Awaiting approval' WHEN 'APPROVED' THEN 'Approved' WHEN 'REJECTED' THEN 'Rejected' ELSE 'Cancelled' END END`;
const PRIORITY_LABEL = sql`initcap(q.priority)`;
const LEVEL_LABEL = sql`CASE WHEN q.current_level IS NULL THEN NULL ELSE q.current_level::text || ' of ' || q.level_count::text || ': ' || q.level_name END`;

/** When a waiting or decided request reached a level: at submission, or when the level before was decided. */
const enteredAt = (level: Prisma.Sql, request: Prisma.Sql, school: Prisma.Sql, submittedAt: Prisma.Sql) =>
  sql`CASE WHEN ${level} = 1 THEN ${submittedAt} ELSE (SELECT p.decided_at FROM procurement_decisions p WHERE p.school_id = ${school} AND p.request_id = ${request} AND p.level = ${level} - 1) END`;

/** One row per decision made on a matching request, with the hours spent at that level. */
export const decisions = (m: Matching) => sql`SELECT c.id, q.reference, q.number, q.requester, q.department, c.level,
    (SELECT w.name FROM procurement_workflow_levels w JOIN procurement_requests r ON r.school_id = w.school_id AND r.workflow_version_id = w.version_id
      WHERE r.school_id = c.school_id AND r.id = c.request_id AND w.position = c.level) AS level_name,
    u.full_name AS approver, c.decision::text AS decision, c.decided_at, q.id AS request_id,
    EXTRACT(EPOCH FROM (c.decided_at - ${enteredAt(sql`c.level`, sql`c.request_id`, sql`c.school_id`, sql`q.submitted_at`)})) / 3600 AS hours
  FROM (${requests(m)}) q
  JOIN procurement_decisions c ON c.school_id = ${m.schoolId}::uuid AND c.request_id = q.id
  JOIN users u ON u.id = c.decided_by_user_id`;

/** Estimated totals of the requests a condition picks out, by currency. */
export const valueBy = (m: Matching, condition: Prisma.Sql = sql`true`) =>
  sql`SELECT q.currency, COALESCE(SUM(q.total), 0)::numeric(20,2)::text AS value FROM (${requests(m)}) q WHERE ${condition} GROUP BY q.currency ORDER BY q.currency`;

const totalsMetrics = async (ctx: ReportContext, m: Matching, label: string): Promise<Metric[]> => {
  const [{ n }] = await ctx.db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM (${requests(m)}) q`;
  const values = await ctx.db.$queryRaw<{ currency: string; value: string }[]>(valueBy(m));
  return [{ label: 'Requests', value: n }, ...values.map((v) => ({ label: `${label} (${v.currency})`, value: v.value }))];
};

const FILTERS: (keyof ReportFilters)[] = ['from', 'to', 'search', 'requestStatus', 'priority', 'departmentId', 'procurementCategoryId', 'requesterId', 'approvalLevel'];
const shared = {
  category: 'Procurement' as const,
  // Seeing every request comes with reading them all, or with approving or rejecting them.
  permissions: [P.REQUESTS_READ],
  alternatives: [P.REQUESTS_APPROVE, P.REQUESTS_REJECT],
  filters: FILTERS,
  labels: { from: 'Created from', to: 'Created to' },
  namesSchool: true,
};
const DATES = 'From and to refer to the day the request was created.';
const ESTIMATES = 'Amounts are estimates entered on requests, not purchases or money spent.';
const notes = (_ctx: ReportContext, f: ReportFilters) => [
  ESTIMATES,
  ...(f.procurementCategoryId ? ['With a category chosen, estimated totals count only the lines in that category.'] : []),
];

/** The request columns a grouped report breaks its figures down by. */
const GROUPS = [
  ['Status', STATUS_LABEL],
  ['Priority', PRIORITY_LABEL],
  ['Department', sql`COALESCE(q.department, 'No department')`],
] as const;

/** Each line of a matching request under its catalogue category as it is now. */
const byCategory = (m: Matching) => sql`SELECT COALESCE(g.name, CASE WHEN i.id IS NULL THEN 'Not in catalogue' ELSE 'Uncategorised' END) AS label, q.id, q.currency,
    ROUND(l.estimated_unit_cost * l.quantity, 2) AS amount
  FROM (${requests(m)}) q
  JOIN procurement_request_lines l ON l.school_id = ${m.schoolId}::uuid AND l.request_id = q.id AND ${inChosenCategory(m.schoolId, m.filters.procurementCategoryId)}
  LEFT JOIN procurement_items i ON i.school_id = l.school_id AND i.id = l.item_id
  LEFT JOIN procurement_categories g ON g.school_id = i.school_id AND g.id = i.category_id`;

export const PROCUREMENT_REPORTS: ReportDefinition[] = [
  {
    ...shared,
    key: 'procurement-requests', name: 'Procurement request summary', description: 'Every request, where it stands and what it is estimated to cost.', dateContext: DATES,
    columns: [col('reference', 'Reference'), col('requester', 'Requester'), col('department', 'Department'), col('createdAt', 'Request date', 'datetime'), col('submittedAt', 'Submitted', 'datetime'), col('priority', 'Priority'), col('status', 'Status'), col('currency', 'Currency'), col('estimatedTotal', 'Estimated total', 'money'), col('level', 'Approval level'), col('lastActivity', 'Last activity', 'datetime')],
    sort: { column: 'createdAt', direction: 'desc' },
    sortBy: { reference: '_number' },
    query: async (ctx, f) => sql`SELECT q.id AS _id, q.number AS _number, q.id AS "_requestId", q.reference AS "reference", q.requester AS "requester", q.department AS "department", q.created_at AS "createdAt", q.submitted_at AS "submittedAt",
      ${PRIORITY_LABEL} AS "priority", ${STATUS_LABEL} AS "status", q.currency AS "currency", q.total AS "estimatedTotal", ${LEVEL_LABEL} AS "level", q.updated_at AS "lastActivity" FROM (${requests(await matchingOf(ctx, f))}) q`,
    summary: async (ctx, f) => totalsMetrics(ctx, await matchingOf(ctx, f), 'Estimated total'),
    notes,
  },
  {
    ...shared,
    key: 'procurement-status', name: 'Procurement request status', description: 'How many requests there are by status, priority, department and category.', dateContext: DATES,
    columns: [col('group', 'Grouped by'), col('value', 'Value'), col('requests', 'Requests', 'int'), col('share', 'Share of requests (%)', 'percent')],
    sort: { column: 'group', direction: 'asc' },
    query: async (ctx, f) => {
      const m = await matchingOf(ctx, f);
      const parts = GROUPS.map(([group, label]) => sql`SELECT ${group}::text AS grouping, ${label} AS label, q.id FROM (${requests(m)}) q`);
      parts.push(sql`SELECT 'Category'::text, c.label, c.id FROM (${byCategory(m)}) c`);
      return sql`SELECT x.grouping || ':' || x.label AS _id, x.grouping AS "group", x.label AS "value", COUNT(DISTINCT x.id)::int AS "requests",
        ROUND(COUNT(DISTINCT x.id) * 100.0 / NULLIF((SELECT COUNT(*) FROM (${requests(m)}) a), 0), 1) AS "share"
        FROM (${Prisma.join(parts, ' UNION ALL ')}) x GROUP BY x.grouping, x.label`;
    },
    summary: async (ctx, f) => totalsMetrics(ctx, await matchingOf(ctx, f), 'Estimated total'),
    notes: (ctx, f) => ['A request with items in several categories counts once in each, so category shares can add up to more than 100%.', ...notes(ctx, f)],
  },
  {
    ...shared,
    key: 'procurement-pending', name: 'Pending procurement approvals', description: 'Requests waiting for a decision, how long they have waited, and which are blocked.', dateContext: DATES,
    filters: FILTERS.filter((k) => k !== 'requestStatus'),
    columns: [col('reference', 'Reference'), col('requester', 'Requester'), col('department', 'Department'), col('submittedAt', 'Submitted', 'datetime'), col('level', 'Approval level'), col('waitingSince', 'Waiting at this level since', 'datetime'), col('daysWaiting', 'Days waiting', 'decimal'), col('currency', 'Currency'), col('estimatedTotal', 'Estimated total', 'money'), col('approver', 'Can it be approved?')],
    sort: { column: 'daysWaiting', direction: 'desc' },
    sortBy: { reference: '_number' },
    query: async (ctx, f) => {
      const entered = enteredAt(sql`q.current_level`, sql`q.id`, sql`${ctx.schoolId}::uuid`, sql`q.submitted_at`);
      return sql`SELECT q.id AS _id, q.number AS _number, q.id AS "_requestId", q.reference AS "reference", q.requester AS "requester", q.department AS "department", q.submitted_at AS "submittedAt", ${LEVEL_LABEL} AS "level",
        ${entered} AS "waitingSince", ROUND((EXTRACT(EPOCH FROM (now() - ${entered})) / 86400)::numeric, 2) AS "daysWaiting", q.currency AS "currency", q.total AS "estimatedTotal",
        CASE WHEN q.blocked THEN 'Blocked: no eligible approver' ELSE 'Has an eligible approver' END AS "approver"
        FROM (${requests(await matchingOf(ctx, { ...f, requestStatus: 'SUBMITTED' }))}) q`;
    },
    summary: async (ctx, f) => {
      const m = await matchingOf(ctx, { ...f, requestStatus: 'SUBMITTED' });
      const [{ n }] = await ctx.db.$queryRaw<{ n: number }[]>`SELECT COUNT(*) FILTER (WHERE q.blocked)::int AS n FROM (${requests(m)}) q`;
      return [...(await totalsMetrics(ctx, m, 'Estimated value awaiting')), { label: 'Blocked', value: n }];
    },
    notes,
  },
  {
    ...shared,
    key: 'procurement-approvals', name: 'Procurement approval performance', description: 'Each decision, who made it and how long the request waited at that level.',
    dateContext: `${DATES} Time taken runs from submission, or the previous level's decision, to this decision; time as a draft does not count.`,
    columns: [col('reference', 'Reference'), col('level', 'Level', 'int'), col('levelName', 'Level name'), col('approver', 'Approver'), col('decision', 'Decision', 'code'), col('decidedAt', 'Decided', 'datetime'), col('hours', 'Hours taken', 'decimal')],
    sort: { column: 'decidedAt', direction: 'desc' },
    sortBy: { reference: '_number' },
    query: async (ctx, f) => sql`SELECT x.id AS _id, x.number AS _number, x.request_id AS "_requestId", x.reference AS "reference", x.level AS "level", x.level_name AS "levelName", x.approver AS "approver", x.decision AS "decision",
      x.decided_at AS "decidedAt", ROUND(x.hours::numeric, 2) AS "hours" FROM (${decisions(await matchingOf(ctx, f))}) x`,
    summary: async (ctx, f) => {
      const all = decisions(await matchingOf(ctx, f));
      const [t] = await ctx.db.$queryRaw<{ approved: number; rejected: number; average: string | null; median: string | null }[]>`
        SELECT COUNT(*) FILTER (WHERE x.decision = 'APPROVED')::int AS approved, COUNT(*) FILTER (WHERE x.decision = 'REJECTED')::int AS rejected,
          ROUND(AVG(x.hours)::numeric, 2)::text AS average, ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY x.hours))::numeric, 2)::text AS median FROM (${all}) x`;
      const levels = await ctx.db.$queryRaw<{ level: number; average: string }[]>`
        SELECT x.level, ROUND(AVG(x.hours)::numeric, 2)::text AS average FROM (${all}) x GROUP BY x.level ORDER BY x.level`;
      return [
        { label: 'Approvals', value: t.approved }, { label: 'Rejections', value: t.rejected },
        { label: 'Average hours to decide', value: t.average }, { label: 'Median hours to decide', value: t.median },
        ...levels.map((l) => ({ label: `Average hours at level ${l.level}`, value: l.average })),
      ];
    },
  },
  {
    ...shared,
    key: 'procurement-value', name: 'Estimated procurement value', description: 'Estimated request values by status, department, category, priority and month.', dateContext: `${DATES} Months are those of creation.`,
    columns: [col('group', 'Grouped by'), col('value', 'Value'), col('currency', 'Currency'), col('requests', 'Requests', 'int'), col('estimatedTotal', 'Estimated value', 'money')],
    sort: { column: 'group', direction: 'asc' },
    query: async (ctx, f) => {
      const m = await matchingOf(ctx, f);
      const groups = [...GROUPS, ['Month', sql`to_char(q.created_at AT TIME ZONE ${m.timeZone}, 'YYYY-MM')`] as const];
      const parts = groups.map(([group, label]) => sql`SELECT ${group}::text AS grouping, ${label} AS label, q.id, q.currency, q.total AS amount FROM (${requests(m)}) q`);
      parts.push(sql`SELECT 'Category'::text, c.label, c.id, c.currency, c.amount FROM (${byCategory(m)}) c`);
      return sql`SELECT x.grouping || ':' || x.label || ':' || x.currency AS _id, x.grouping AS "group", x.label AS "value", x.currency AS "currency", COUNT(DISTINCT x.id)::int AS "requests",
        COALESCE(SUM(x.amount), 0) AS "estimatedTotal" FROM (${Prisma.join(parts, ' UNION ALL ')}) x GROUP BY x.grouping, x.label, x.currency`;
    },
    summary: async (ctx, f) => totalsMetrics(ctx, await matchingOf(ctx, f), 'Estimated value'),
    notes: (ctx, f) => ['Each grouping adds up to the same total. Do not add the groupings together.', ...notes(ctx, f)],
  },
  {
    ...shared,
    key: 'procurement-requesters', name: 'Procurement requester activity', description: 'What each person has asked for and what became of it.', dateContext: DATES,
    columns: [col('requester', 'Requester'), col('currency', 'Currency'), col('created', 'Created', 'int'), col('submitted', 'Submitted', 'int'), col('approved', 'Approved', 'int'), col('rejected', 'Rejected', 'int'), col('cancelled', 'Cancelled', 'int'), col('estimatedTotal', 'Estimated value', 'money')],
    sort: { column: 'requester', direction: 'asc' },
    query: async (ctx, f) => sql`SELECT q.requester_staff_id::text || q.currency AS _id, q.requester AS "requester", q.currency AS "currency", COUNT(*)::int AS "created", COUNT(q.submitted_at)::int AS "submitted",
      COUNT(*) FILTER (WHERE q.status = 'APPROVED')::int AS "approved", COUNT(*) FILTER (WHERE q.status = 'REJECTED')::int AS "rejected", COUNT(*) FILTER (WHERE q.status = 'CANCELLED')::int AS "cancelled",
      COALESCE(SUM(q.total), 0) AS "estimatedTotal" FROM (${requests(await matchingOf(ctx, f))}) q GROUP BY q.requester_staff_id, q.requester, q.currency`,
    summary: async (ctx, f) => totalsMetrics(ctx, await matchingOf(ctx, f), 'Estimated value'),
    notes: (ctx, f) => ['Estimated value covers every matching request of the person, drafts and cancelled ones included.', ...notes(ctx, f)],
  },
];
