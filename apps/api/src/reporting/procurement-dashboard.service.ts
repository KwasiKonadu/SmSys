import { ForbiddenException, Injectable } from '@nestjs/common';
import { ProcurementPermissions as P } from '../access/permissions/procurement.permissions.js';
import type { SchoolContext } from '../access/school-context.js';
import { seesAll } from '../procurement/request-support.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { invalid } from '../school-config/config-support.js';
import type { ReportFilters } from './filters.js';
import { decisions, matchingOf, requests, valueBy } from './reports/procurement.js';
import { ReportingService } from './reporting.service.js';
import type { ReportDefinition } from './types.js';
import { sql } from './sql.js';

const RECENT = 5;
const MONTHS = 12;
const FILTERS: (keyof ReportFilters)[] = ['from', 'to', 'requestStatus', 'priority', 'departmentId', 'procurementCategoryId', 'requesterId', 'approvalLevel'];

export interface Recent { id: string; reference: string; requester: string; at: Date }

/**
 * The procurement overview. Someone who may see every request sees the school's figures, built from the same
 * query as the procurement reports; someone who may see only their own sees figures about their own.
 */
@Injectable()
export class ProcurementDashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reporting: ReportingService,
  ) {}

  async get(school: SchoolContext, input: ReportFilters) {
    const { schoolId, userId } = school;
    const held = await this.reporting.held(school);
    const all = seesAll(held as Parameters<typeof seesAll>[0]);
    if (!all && !held.has(P.REQUESTS_READ_OWN)) throw new ForbiddenException('You may not see procurement requests');
    const allowed = all ? FILTERS : FILTERS.filter((f) => f !== 'requesterId');
    if (input.requesterId && !all) throw invalid('requesterId', 'You can only see your own requests');
    const filters = await this.reporting.checkFilters(schoolId, { filters: allowed } as ReportDefinition, input);
    const decides = held.has(P.REQUESTS_APPROVE) || held.has(P.REQUESTS_REJECT);
    const filterInfo = [];
    for (const key of allowed) filterInfo.push(await this.reporting.filterInfo(schoolId, key, false, { from: 'Created from', to: 'Created to' }));

    const figures = await this.prisma.$transaction(
      async (db) => {
        const { ctx } = await this.reporting.context(db, school, held);
        const m = await matchingOf(ctx, filters, all ? undefined : userId);
        const rows = sql`(${requests(m)}) q`;
        // One after another: they share the transaction's single connection.
        const [counts] = await db.$queryRaw<{ total: number; draft: number; awaiting: number; blocked: number; approved: number; rejected: number; cancelled: number; mine: number }[]>`
          SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE q.status = 'DRAFT')::int AS draft, COUNT(*) FILTER (WHERE q.status = 'SUBMITTED')::int AS awaiting,
            COUNT(*) FILTER (WHERE q.blocked)::int AS blocked, COUNT(*) FILTER (WHERE q.status = 'APPROVED')::int AS approved, COUNT(*) FILTER (WHERE q.status = 'REJECTED')::int AS rejected,
            COUNT(*) FILTER (WHERE q.status = 'CANCELLED')::int AS cancelled, COUNT(*) FILTER (WHERE q.status = 'SUBMITTED' AND q.requester_user_id <> ${userId}::uuid)::int AS mine
          FROM ${rows}`;
        const values = {
          submitted: await db.$queryRaw<Value[]>(valueBy(m, sql`q.submitted_at IS NOT NULL`)),
          awaiting: await db.$queryRaw<Value[]>(valueBy(m, sql`q.status = 'SUBMITTED'`)),
          approved: await db.$queryRaw<Value[]>(valueBy(m, sql`q.status = 'APPROVED'`)),
          rejected: await db.$queryRaw<Value[]>(valueBy(m, sql`q.status = 'REJECTED'`)),
          cancelled: await db.$queryRaw<Value[]>(valueBy(m, sql`q.status = 'CANCELLED'`)),
        };
        // Level names belong to each request's own workflow version, so one position may carry several.
        const byLevel = await db.$queryRaw<{ level: number; name: string; requests: number }[]>`
          SELECT q.current_level AS level, string_agg(DISTINCT q.level_name, ' / ') AS name, COUNT(*)::int AS requests FROM ${rows}
          WHERE q.status = 'SUBMITTED' GROUP BY q.current_level ORDER BY q.current_level`;
        const performance = await db.$queryRaw<{ level: number; name: string; decisions: number; approvals: number; averageHours: string }[]>`
          SELECT x.level, string_agg(DISTINCT x.level_name, ' / ') AS name, COUNT(*)::int AS decisions, COUNT(*) FILTER (WHERE x.decision = 'APPROVED')::int AS approvals,
            ROUND(AVG(x.hours)::numeric, 2)::text AS "averageHours" FROM (${decisions(m)}) x GROUP BY x.level ORDER BY x.level`;
        const month = sql`to_char(q.created_at AT TIME ZONE ${m.timeZone}, 'YYYY-MM')`;
        const overTime = await db.$queryRaw<{ month: string; requests: number }[]>`
          SELECT * FROM (SELECT ${month} AS month, COUNT(*)::int AS requests FROM ${rows} GROUP BY 1 ORDER BY 1 DESC LIMIT ${MONTHS}) t ORDER BY month`;
        const valueOverTime = await db.$queryRaw<{ month: string; currency: string; value: string }[]>`
          SELECT ${month} AS month, q.currency, COALESCE(SUM(q.total), 0)::numeric(20,2)::text AS value FROM ${rows}
          WHERE ${month} = ANY(${overTime.map((r) => r.month)}::text[]) GROUP BY 1, 2 ORDER BY 1, 2`;
        const byDepartment = await db.$queryRaw<{ departmentId: string | null; department: string; requests: number }[]>`
          SELECT q.department_id AS "departmentId", COALESCE(q.department, 'No department') AS department, COUNT(*)::int AS requests FROM ${rows}
          GROUP BY q.department_id, q.department ORDER BY 3 DESC, 2 LIMIT 10`;
        const recent = (at: ReturnType<typeof sql>, condition: ReturnType<typeof sql>) => db.$queryRaw<Recent[]>`
          SELECT q.id, q.reference, q.requester, ${at} AS at FROM ${rows} WHERE ${condition} ORDER BY ${at} DESC, q.number DESC LIMIT ${RECENT}`;
        return {
          timeZone: ctx.timeZone,
          counts: { total: counts.total, draft: counts.draft, awaiting: counts.awaiting, blocked: counts.blocked, approved: counts.approved, rejected: counts.rejected, cancelled: counts.cancelled },
          awaitingMyDecision: decides ? counts.mine : null,
          completedApprovals: performance.reduce((n, p) => n + p.approvals, 0),
          byLevel, performance, values, overTime, valueOverTime, byDepartment,
          recent: {
            submitted: await recent(sql`q.submitted_at`, sql`q.submitted_at IS NOT NULL`),
            approved: await recent(sql`q.decided_at`, sql`q.status = 'APPROVED'`),
            rejected: await recent(sql`q.decided_at`, sql`q.status = 'REJECTED'`),
            cancelled: await recent(sql`q.cancelled_at`, sql`q.status = 'CANCELLED'`),
            // When a request became blocked is not recorded, so these are those blocked now, by last activity.
            blocked: await recent(sql`q.updated_at`, sql`q.blocked`),
          },
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 30_000 },
    );
    return { scope: all ? ('school' as const) : ('own' as const), filters, filterInfo, ...figures, generatedAt: new Date().toISOString() };
  }
}

export interface Value { currency: string; value: string }
