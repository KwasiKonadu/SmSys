import { ForbiddenException, Injectable } from '@nestjs/common';
import { settleAccessGrants } from '../access/access-grant-lock.js';
import { AuthorizationService } from '../access/authorization.service.js';
import type { SchoolContext } from '../access/school-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { definitionOf } from '../notifications/catalogue.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertFresh, changesOf, conflict, invalid, isoDate, notFound, SchoolConfigService, toDate } from '../school-config/config-support.js';
import { fullName } from '../staff/staff-support.js';
import { historyOf } from './history.js';
import { announceRequest, keysOf } from './notify.js';
import type { AllRequestsQuery, DraftInput, DraftUpdate, LineUpdate, NewLine, RequestQuery } from './request-schemas.js';
import { blockedRequests, eligibleApprover, isBlocked, referenceOf, seesAll, someApprovers } from './request-support.js';

type Tx = Prisma.TransactionClient;
type Client = Tx | PrismaService;

export const MAX_LINES = 100;
/** How many catalogue items are offered for choosing. */
const MAX_OFFERED = 1000;
const APPROVE = 'school.procurement.requests.approve';

const eventFor = (request: { id: string; number: number }) => ({ requestId: request.id, reference: referenceOf(request.number) });

const include = {
  lines: {
    orderBy: { position: 'asc' },
    include: { item: { select: { status: true, category: { select: { status: true } } } } },
  },
  department: { select: { id: true, name: true } },
  requesterStaff: { select: { firstName: true, otherNames: true, lastName: true } },
  workflowVersion: { select: { version: true, levels: { orderBy: { position: 'asc' }, select: { position: true, name: true } } } },
  decisions: { orderBy: { level: 'asc' }, include: { decidedBy: { select: { user: { select: { fullName: true } } } } } },
} satisfies Prisma.ProcurementRequestInclude;
type Request = Prisma.ProcurementRequestGetPayload<{ include: typeof include }>;
type Line = Request['lines'][number];

/** Why a line's catalogue item can no longer be asked for, if it cannot. */
const unavailableReason = (line: Line) => {
  if (!line.item) return null;
  if (line.item.status !== 'ACTIVE') return 'This catalogue item is no longer active.';
  if (line.item.category?.status !== 'ACTIVE') return 'This item’s catalogue category is no longer active.';
  return null;
};

const lineTotal = (line: Line) => line.estimatedUnitCost?.mul(line.quantity).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP) ?? null;

/** Estimates only: nothing here is money spent or owed. */
function totalsOf(lines: Line[]) {
  const totals = lines.map(lineTotal).filter((t) => t !== null);
  return {
    lineCount: lines.length,
    estimatedLines: totals.length,
    estimatedTotal: totals.length ? totals.reduce((sum, t) => sum.add(t), new Prisma.Decimal(0)).toFixed(2) : null,
  };
}

function summary(request: Request, approvers: string[]) {
  const levels = request.workflowVersion?.levels;
  return {
    id: request.id,
    reference: referenceOf(request.number),
    status: request.status,
    priority: request.priority,
    reason: request.reason,
    neededBy: request.neededBy && isoDate(request.neededBy),
    department: request.department,
    requester: fullName(request.requesterStaff),
    currency: request.currency,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    submittedAt: request.submittedAt,
    cancelledAt: request.cancelledAt,
    decidedAt: request.decidedAt,
    /** Every change moves `updatedAt`, so it is when something last happened. */
    lastActivityAt: request.updatedAt,
    completedAt: request.decidedAt ?? request.cancelledAt,
    blocked: isBlocked(request, approvers),
    totals: totalsOf(request.lines),
    approval: levels ? { level: request.currentLevel!, levels: levels.length, levelName: levels.find((l) => l.position === request.currentLevel)?.name ?? '' } : null,
  };
}

/** The workflow a request was submitted under, and what has been decided at each of its levels. */
const stepsOf = (request: Request) =>
  (request.workflowVersion?.levels ?? []).map((level) => {
    const made = request.decisions.find((d) => d.level === level.position);
    return {
      position: level.position,
      name: level.name,
      decision: made ? { decision: made.decision, by: made.decidedBy.user.fullName, at: made.decidedAt, comment: made.comment } : null,
    };
  });

const present = (request: Request, userId: string, approvers: string[]) => ({
  ...summary(request, approvers),
  mine: request.requesterUserId === userId,
  workflowVersion: request.workflowVersion?.version ?? null,
  steps: stepsOf(request),
  lines: request.lines.map((line) => ({
    id: line.id,
    itemId: line.itemId,
    description: line.description,
    unit: line.unit,
    quantity: line.quantity.toString(),
    specifications: line.specifications,
    estimatedUnitCost: line.estimatedUnitCost?.toFixed(2) ?? null,
    estimatedTotal: lineTotal(line)?.toFixed(2) ?? null,
    // A submitted request stands as it was worded; only a draft is judged against the catalogue as it is now.
    unavailable: request.status === 'DRAFT' ? unavailableReason(line) : null,
  })),
});

/**
 * A staff member's own procurement requests: drafts, their lines, and submission into the school's approval
 * workflow. Every write takes the school's configuration lock, as catalogue, staff and department changes do,
 * so what is checked here is still true when it is saved. The database holds the essential rules besides.
 */
@Injectable()
export class RequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SchoolConfigService,
    private readonly authorization: AuthorizationService,
  ) {}

  permissionsOf(context: SchoolContext) {
    return this.authorization.getSchoolPermissions(context);
  }

  private record(tx: Tx, schoolId: string, userId: string, action: string, request: { id: string; number: number }, extra: Record<string, Prisma.InputJsonValue | null> = {}) {
    const type = action === 'submitted' ? 'PROCUREMENT_REQUEST_SUBMITTED' : 'PROCUREMENT_REQUEST_CHANGED';
    return this.config.record(tx, type, schoolId, userId, { action, ...eventFor(request), ...extra });
  }

  /** The requester's own active staff record, or a refusal that says what is missing. */
  private async requester(client: Client, schoolId: string, userId: string) {
    const refuse = (message: string) => new ForbiddenException({ statusCode: 403, code: 'REQUESTER_NOT_ELIGIBLE', message });
    const membership = await client.schoolMembership.findFirst({ where: { schoolId, userId, status: 'ACTIVE', user: { status: 'ACTIVE' } }, select: { id: true } });
    if (!membership) throw refuse('Your access to this school is not active.');
    const staff = await client.staff.findFirst({ where: { schoolId, userId }, select: { id: true, status: true, archivedAt: true } });
    if (!staff) throw refuse('Your account is not linked to a staff record in this school. Ask an administrator to link it before raising requests.');
    if (staff.status !== 'ACTIVE' || staff.archivedAt) throw refuse('Your staff record is not active, so you cannot raise requests.');
    return staff;
  }

  private departmentsOf(client: Client, schoolId: string, staffId: string) {
    return client.staffDepartment.findMany({
      where: { schoolId, status: 'ACTIVE', members: { some: { staffId } } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  private async assertDepartment(tx: Tx, schoolId: string, staffId: string, departmentId: string) {
    if (!(await this.departmentsOf(tx, schoolId, staffId)).some((d) => d.id === departmentId)) {
      throw invalid('departmentId', 'Choose an active department you belong to');
    }
  }

  /** Today where the school is. */
  private async today(client: Client, schoolId: string) {
    const profile = await client.schoolProfile.findUniqueOrThrow({ where: { schoolId }, select: { timeZone: true } });
    return new Intl.DateTimeFormat('en-CA', { timeZone: profile.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  private async assertNeededBy(tx: Tx, schoolId: string, neededBy: string) {
    const today = await this.today(tx, schoolId);
    if (neededBy < today) throw invalid('neededBy', 'The date needed cannot be in the past');
    if (Number(neededBy.slice(0, 4)) > Number(today.slice(0, 4)) + 5) throw invalid('neededBy', 'The date needed is too far ahead');
  }

  // --- Reading ------------------------------------------------------------

  /** What the request form offers: whether this person may raise one, their departments, and what can be chosen. */
  async options(schoolId: string, userId: string) {
    let staffId: string;
    try {
      staffId = (await this.requester(this.prisma, schoolId, userId)).id;
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      return { eligible: false as const, message: (error.getResponse() as { message: string }).message };
    }
    const [departments, items, used] = await Promise.all([
      this.departmentsOf(this.prisma, schoolId, staffId),
      this.prisma.procurementItem.findMany({
        where: { schoolId, status: 'ACTIVE', category: { status: 'ACTIVE' } },
        select: { id: true, name: true, unit: true, description: true, category: { select: { name: true } } },
        orderBy: [{ category: { name: 'asc' } }, { name: 'asc' }],
        take: MAX_OFFERED,
      }),
      this.prisma.procurementItem.findMany({ where: { schoolId }, distinct: ['unit'], select: { unit: true }, orderBy: { unit: 'asc' } }),
    ]);
    return {
      eligible: true as const,
      departments,
      items: items.map((i) => ({ id: i.id, name: i.name, unit: i.unit, description: i.description, category: i.category!.name })),
      units: used.map((u) => u.unit),
    };
  }

  mine(schoolId: string, userId: string, q: RequestQuery) {
    return this.list(schoolId, q, { requesterUserId: userId });
  }

  /** The instant a day starts where the school is. */
  private startOfDay(day: string, timeZone: string) {
    const guess = new Date(`${day}T00:00:00.000Z`);
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(guess).map((p) => [p.type, Number(p.value)]),
    );
    return new Date(2 * guess.getTime() - Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second));
  }

  /** One page of requests within `scope`, filtered, ordered and counted by the database. */
  private async list(schoolId: string, q: AllRequestsQuery, scope: Prisma.ProcurementRequestWhereInput) {
    const number = q.search ? /^(?:PR-?)?0*(\d{1,9})$/i.exec(q.search)?.[1] : undefined;
    const text = { contains: q.search, mode: 'insensitive' as const };
    const approvers = await someApprovers(this.prisma, schoolId);
    const and: Prisma.ProcurementRequestWhereInput[] = [scope];
    if (q.status === 'BLOCKED') and.push(blockedRequests(approvers));
    else if (q.status) and.push({ status: q.status });
    if (q.search) {
      and.push({
        OR: [
          { reason: text },
          { lines: { some: { description: text } } },
          ...(scope.requesterUserId ? [] : q.search.split(/\s+/).length === 1
            ? [{ requesterStaff: { firstName: text } }, { requesterStaff: { lastName: text } }]
            // A full name: every word in one of its parts.
            : [{ AND: q.search.split(/\s+/).map((word) => ({ requesterStaff: { OR: [{ firstName: { contains: word, mode: 'insensitive' as const } }, { otherNames: { contains: word, mode: 'insensitive' as const } }, { lastName: { contains: word, mode: 'insensitive' as const } }] } })) }]),
          ...(number ? [{ number: Number(number) }] : []),
        ],
      });
    }
    if (q.createdFrom || q.createdTo) {
      const { timeZone } = await this.prisma.schoolProfile.findUniqueOrThrow({ where: { schoolId }, select: { timeZone: true } });
      const after = q.createdTo && new Date(new Date(`${q.createdTo}T00:00:00.000Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
      and.push({ createdAt: { ...(q.createdFrom && { gte: this.startOfDay(q.createdFrom, timeZone) }), ...(after && { lt: this.startOfDay(after, timeZone) }) } });
    }
    const where: Prisma.ProcurementRequestWhereInput = { schoolId, ...(q.priority && { priority: q.priority }), ...(q.departmentId && { departmentId: q.departmentId }), AND: and };
    // Unless another order is asked for: what has waited longest among those waiting, otherwise the newest.
    const orderBy: Prisma.ProcurementRequestOrderByWithRelationInput[] = q.sort === 'activity'
      ? [{ updatedAt: q.order }, { number: q.order }]
      : q.sort === 'created'
        ? [{ createdAt: q.order }, { number: q.order }]
        : q.status === 'SUBMITTED' && !scope.requesterUserId
          ? [{ submittedAt: 'asc' }, { number: 'asc' }]
          : [{ number: 'desc' }];
    const [rows, total] = await Promise.all([
      this.prisma.procurementRequest.findMany({ where, include, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.procurementRequest.count({ where }),
    ]);
    return { items: rows.map((r) => summary(r, approvers)), total, page: q.page, pageSize: q.pageSize };
  }

  private async load(client: Client, schoolId: string, id: string, userId?: string) {
    const request = await client.procurementRequest.findFirst({ where: { id, schoolId, ...(userId && { requesterUserId: userId }) }, include });
    if (!request) throw notFound('Request');
    return request;
  }

  /** The requester's own request, as their changes return it. */
  private async own(schoolId: string, userId: string, id: string) {
    return this.detail(await this.load(this.prisma, schoolId, id, userId), userId, await this.permissionsFor(schoolId, userId));
  }

  private async permissionsFor(schoolId: string, userId: string) {
    const context = await this.authorization.resolveSchoolContext(userId, schoolId);
    return context ? this.authorization.getSchoolPermissions(context) : new Set<never>();
  }

  /** One request: the caller's own, or any of the school's for someone who may see them all. */
  async view(context: SchoolContext, id: string) {
    const permissions = await this.permissionsOf(context);
    const request = await this.load(this.prisma, context.schoolId, id, seesAll(permissions) ? undefined : context.userId);
    return this.detail(request, context.userId, permissions);
  }

  /** The request with its history, what this person may do to it, and why it is stuck if it is. */
  private async detail(request: Request, userId: string, permissions: Awaited<ReturnType<RequestsService['permissionsOf']>>) {
    const mine = request.requesterUserId === userId;
    const awaiting = request.status === 'SUBMITTED';
    const [approvers, history] = await Promise.all([someApprovers(this.prisma, request.schoolId), historyOf(this.prisma, request.schoolId, request.id)]);
    const blocked = isBlocked(request, approvers);
    const cancelled = history.find((h) => h.action === 'cancelled');
    return {
      ...present(request, userId, approvers),
      history,
      cancellation: cancelled ? { by: cancelled.by, at: cancelled.at, reason: cancelled.note } : null,
      actions: {
        approve: awaiting && !mine && permissions.has(APPROVE),
        reject: awaiting && !mine && permissions.has('school.procurement.requests.reject'),
        cancel: mine && (blocked || request.status === 'DRAFT') && permissions.has('school.procurement.requests.create'),
      },
      blockedReason: blocked
        ? 'Nobody other than the requester currently has permission to approve procurement requests. It cannot be approved until someone does; the requester may cancel it.'
        : null,
    };
  }

  /** Every request of the school, for those who may see them all. */
  async all(schoolId: string, q: AllRequestsQuery) {
    const [page, departments] = await Promise.all([
      this.list(schoolId, q, {}),
      this.prisma.staffDepartment.findMany({ where: { schoolId, procurementRequests: { some: {} } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    return { ...page, departments };
  }

  /** What was sent about one request, to whom, and how far each channel got. No message text. */
  async notifications(context: SchoolContext, id: string) {
    const permissions = await this.permissionsOf(context);
    // Leave to watch messages is not leave to see a request: that is asked as for the request itself.
    if (!seesAll(permissions) && !permissions.has('school.procurement.requests.read_own')) throw notFound('Request');
    const request = await this.load(this.prisma, context.schoolId, id, seesAll(permissions) ? undefined : context.userId);
    const rows = await this.prisma.notification.findMany({
      where: { schoolId: context.schoolId, event: { dedupeKey: { in: keysOf(id, request.workflowVersion?.levels.length ?? 0) } } },
      include: { deliveries: { orderBy: { channel: 'asc' } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return {
      items: rows.map((n) => ({
        id: n.id,
        event: definitionOf(n.eventType)?.label ?? n.eventType,
        recipient: n.recipientName,
        createdAt: n.createdAt,
        readAt: n.readAt,
        channels: n.deliveries.map((d) => ({ channel: d.channel, status: d.status, skipReason: d.skipReason, sentAt: d.sentAt })),
      })),
    };
  }

  // --- Drafts -------------------------------------------------------------

  async create(schoolId: string, userId: string, input: DraftInput) {
    const id = await this.config.write(schoolId, async (tx) => {
      const staff = await this.requester(tx, schoolId, userId);
      if (input.departmentId) await this.assertDepartment(tx, schoolId, staff.id, input.departmentId);
      if (input.neededBy) await this.assertNeededBy(tx, schoolId, input.neededBy);
      const profile = await tx.schoolProfile.findUniqueOrThrow({ where: { schoolId }, select: { currencyCode: true } });
      // The database gives the request its number.
      const request = await tx.procurementRequest.create({
        data: {
          schoolId, requesterStaffId: staff.id, requesterUserId: userId, reason: input.reason, priority: input.priority,
          departmentId: input.departmentId ?? null, neededBy: input.neededBy ? toDate(input.neededBy) : null, currency: profile.currencyCode,
        },
      });
      await this.record(tx, schoolId, userId, 'created', request);
      return request.id;
    });
    return this.own(schoolId, userId, id);
  }

  /** Runs a change to the person's own draft, as they last saw it. */
  private async onDraft(schoolId: string, userId: string, id: string, expectedUpdatedAt: string, work: (tx: Tx, request: Request) => Promise<void>, alsoAwaiting = false) {
    await this.config.write(schoolId, async (tx) => {
      const request = await this.load(tx, schoolId, id, userId);
      if (request.status !== 'DRAFT' && !(alsoAwaiting && request.status === 'SUBMITTED')) throw conflict('REQUEST_NOT_DRAFT', `This request is ${request.status.toLowerCase()} and can no longer be changed.`);
      assertFresh(request.updatedAt, expectedUpdatedAt);
      await work(tx, request);
    });
    return this.own(schoolId, userId, id);
  }

  /** A change to a line is a change to the request: it moves the request's version on. */
  private touch(tx: Tx, id: string) {
    return tx.procurementRequest.update({ where: { id }, data: { updatedAt: new Date() } });
  }

  update(schoolId: string, userId: string, id: string, input: DraftUpdate) {
    const { expectedUpdatedAt, ...rest } = input;
    const fields = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) as typeof rest;
    return this.onDraft(schoolId, userId, id, expectedUpdatedAt, async (tx, request) => {
      const staff = await this.requester(tx, schoolId, userId);
      const changes = changesOf(request as unknown as Record<string, unknown>, fields as Record<string, unknown>);
      if (Object.keys(changes).length === 0) return;
      if (changes.departmentId && fields.departmentId) await this.assertDepartment(tx, schoolId, staff.id, fields.departmentId);
      if (changes.neededBy && fields.neededBy) await this.assertNeededBy(tx, schoolId, fields.neededBy);
      await tx.procurementRequest.update({
        where: { id },
        data: {
          ...(changes.reason && { reason: fields.reason }),
          ...(changes.priority && { priority: fields.priority }),
          ...(changes.departmentId && { departmentId: fields.departmentId }),
          ...(changes.neededBy && { neededBy: fields.neededBy ? toDate(fields.neededBy) : null }),
        },
      });
      await this.record(tx, schoolId, userId, 'edited', request, { changes });
    });
  }

  /** The catalogue item being chosen: this school's, and available now. */
  private async selectable(tx: Tx, schoolId: string, itemId: string) {
    const item = await tx.procurementItem.findFirst({ where: { id: itemId, schoolId }, include: { category: { select: { status: true } } } });
    if (!item) throw invalid('itemId', 'Choose an item from this school’s catalogue');
    if (item.status !== 'ACTIVE' || item.category?.status !== 'ACTIVE') throw invalid('itemId', `"${item.name}" is not available to request`);
    return item;
  }

  addLine(schoolId: string, userId: string, id: string, input: NewLine) {
    return this.onDraft(schoolId, userId, id, input.expectedUpdatedAt, async (tx, request) => {
      await this.requester(tx, schoolId, userId);
      if (request.lines.length >= MAX_LINES) throw conflict('TOO_MANY_LINES', `A request can have at most ${MAX_LINES} lines`);
      let worded: { itemId: string | null; description: string; unit: string };
      if (input.itemId) {
        // The catalogue supplies the wording; it is copied so that later changes there do not rewrite it.
        if (input.description !== undefined || input.unit !== undefined) throw invalid('itemId', 'A catalogue item brings its own name and unit');
        const item = await this.selectable(tx, schoolId, input.itemId);
        worded = { itemId: item.id, description: item.name, unit: item.unit };
      } else {
        if (!input.description) throw invalid('description', 'Say what is needed');
        if (!input.unit) throw invalid('unit', 'Give the unit, such as box or each');
        worded = { itemId: null, description: input.description, unit: input.unit };
      }
      const line = await tx.procurementRequestLine.create({
        data: {
          schoolId, requestId: id, position: (request.lines.at(-1)?.position ?? 0) + 1, ...worded, quantity: input.quantity,
          specifications: input.specifications ?? null, estimatedUnitCost: input.estimatedUnitCost ?? null,
        },
      });
      await this.touch(tx, id);
      await this.record(tx, schoolId, userId, 'line_added', request, { lineId: line.id, item: line.description, quantity: input.quantity, unit: line.unit });
    });
  }

  updateLine(schoolId: string, userId: string, id: string, lineId: string, input: LineUpdate) {
    return this.onDraft(schoolId, userId, id, input.expectedUpdatedAt, async (tx, request) => {
      await this.requester(tx, schoolId, userId);
      const line = request.lines.find((l) => l.id === lineId);
      if (!line) throw notFound('Line');
      const before = {
        itemId: line.itemId, description: line.description, unit: line.unit, quantity: line.quantity.toString(),
        specifications: line.specifications, estimatedUnitCost: line.estimatedUnitCost?.toFixed(2) ?? null,
      };
      const after = { ...before };
      if (input.quantity !== undefined) after.quantity = new Prisma.Decimal(input.quantity).toString();
      if (input.specifications !== undefined) after.specifications = input.specifications;
      if (input.estimatedUnitCost !== undefined) after.estimatedUnitCost = input.estimatedUnitCost === null ? null : new Prisma.Decimal(input.estimatedUnitCost).toFixed(2);

      const itemId = input.itemId === undefined ? line.itemId : input.itemId;
      if (itemId) {
        if (input.description !== undefined || input.unit !== undefined) throw invalid('itemId', 'A catalogue item brings its own name and unit');
        if (itemId !== line.itemId) {
          const item = await this.selectable(tx, schoolId, itemId);
          Object.assign(after, { itemId: item.id, description: item.name, unit: item.unit });
        }
      } else {
        // Turning a catalogue line into a free one needs its own wording.
        if (line.itemId && !input.description) throw invalid('description', 'Say what is needed');
        if (line.itemId && !input.unit) throw invalid('unit', 'Give the unit, such as box or each');
        Object.assign(after, { itemId: null, description: input.description ?? line.description, unit: input.unit ?? line.unit });
      }

      const changes = changesOf<Record<string, unknown>>(before, after);
      if (Object.keys(changes).length === 0) return;
      await tx.procurementRequestLine.update({ where: { id: lineId }, data: after });
      await this.touch(tx, id);
      await this.record(tx, schoolId, userId, 'line_changed', request, { lineId, item: after.description, changes });
    });
  }

  removeLine(schoolId: string, userId: string, id: string, lineId: string, expectedUpdatedAt: string) {
    return this.onDraft(schoolId, userId, id, expectedUpdatedAt, async (tx, request) => {
      await this.requester(tx, schoolId, userId);
      const line = request.lines.find((l) => l.id === lineId);
      if (!line) throw notFound('Line');
      await tx.procurementRequestLine.delete({ where: { id: lineId } });
      await this.touch(tx, id);
      await this.record(tx, schoolId, userId, 'line_removed', request, { lineId, item: line.description });
    });
  }

  /** Closes the caller's own draft or waiting request; allowed even to someone who has since stopped being staff. */
  /** A draft, or a submitted request that nobody is left to approve. There is no other withdrawal once submitted. */
  cancel(schoolId: string, userId: string, id: string, expectedUpdatedAt: string, reason: string | null = null) {
    return this.onDraft(schoolId, userId, id, expectedUpdatedAt, async (tx, request) => {
      // Asked here, under the lock that decisions take: what the person's screen said may no longer be so.
      if (request.status === 'SUBMITTED') {
        // Access being granted at this moment is waited for, so the answer includes it.
        await settleAccessGrants(tx, schoolId);
        if (await eligibleApprover(tx, schoolId, APPROVE, { besides: userId })) {
          throw conflict('REQUEST_CAN_BE_APPROVED', 'Someone can still approve this request, so it cannot be cancelled.');
        }
      }
      await tx.procurementRequest.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
      await this.record(tx, schoolId, userId, 'cancelled', request, { from: request.status, reason });
      // A draft was nobody's business; a waiting request had people asked to act on it.
      if (request.status === 'SUBMITTED') {
        const level = request.workflowVersion!.levels.find((l) => l.position === request.currentLevel)!;
        await announceRequest(tx, 'procurement.cancelled', { id, schoolId, requesterUserId: userId, reference: referenceOf(request.number) }, userId, level);
      }
    }, true);
  }

  // --- Submission ---------------------------------------------------------

  submit(schoolId: string, userId: string, id: string, expectedUpdatedAt: string) {
    return this.onDraft(schoolId, userId, id, expectedUpdatedAt, async (tx, request) => {
      const staff = await this.requester(tx, schoolId, userId);
      if (staff.id !== request.requesterStaffId) {
        throw conflict('REQUESTER_CHANGED', 'Your account is now linked to a different staff record. Cancel this draft and raise a new one.');
      }
      if (request.lines.length === 0) throw conflict('NO_LINES', 'Add at least one item before submitting.');
      if (!/[\p{L}\p{N}]/u.test(request.reason)) throw invalid('reason', 'Say why this is needed');
      if (request.neededBy) await this.assertNeededBy(tx, schoolId, isoDate(request.neededBy));
      if (request.departmentId) await this.assertDepartment(tx, schoolId, staff.id, request.departmentId);

      const unavailable = request.lines.filter(unavailableReason);
      if (unavailable.length) {
        throw conflict(
          'ITEM_UNAVAILABLE',
          `No longer available in the catalogue: ${unavailable.map((l) => l.description).join(', ')}. Remove or replace ${unavailable.length === 1 ? 'it' : 'them'}, then submit again.`,
          { lineIds: unavailable.map((l) => l.id) },
        );
      }

      const workflow = await tx.procurementWorkflowVersion.findFirst({ where: { schoolId, isActive: true }, select: { id: true, version: true, levels: { orderBy: { position: 'asc' }, take: 1, select: { position: true, name: true } } } });
      if (!workflow) throw conflict('NO_ACTIVE_WORKFLOW', 'Your school has not set up an approval workflow yet, so requests cannot be submitted. Your draft is saved.');
      if (!(await eligibleApprover(tx, schoolId, APPROVE, { besides: userId }))) {
        throw conflict('NO_INDEPENDENT_APPROVER', 'Nobody other than you has permission to approve procurement requests in this school, so this cannot be submitted. Your draft is saved.');
      }

      await tx.procurementRequest.update({ where: { id }, data: { status: 'SUBMITTED', workflowVersionId: workflow.id, currentLevel: 1, submittedAt: new Date() } });
      await this.record(tx, schoolId, userId, 'submitted', request, { workflowVersion: workflow.version, ...totalsOf(request.lines), currency: request.currency });
      const about = { id, schoolId, requesterUserId: userId, reference: referenceOf(request.number) };
      await announceRequest(tx, 'procurement.awaiting_approval', about, userId, workflow.levels[0]);
    });
  }
}
