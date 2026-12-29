import type { NestExpressApplication } from '@nestjs/platform-express';
import { unzipSync } from 'fflate';
import type pg from 'pg';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import { ExportService } from '../src/data/export/export.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { STANDARD_ROLES } from '../src/schools/standard-roles.js';
import { dataWorld } from './support/data-world.js';
import { as } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, truncateAll } from './support/test-app.js';

const P = 'school.procurement.';
const CREATE = `${P}requests.create`;
const APPROVE = `${P}requests.approve`;
const REJECT = `${P}requests.reject`;

/**
 * The rules the database itself holds for procurement. There are no procurement endpoints yet, so these write
 * through the application role's client, as the services to come will.
 */
describe('Procurement foundation', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let fixtures: Fixtures;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    migrator = await connectMigrator();
    fixtures = new Fixtures(prisma);
  });
  beforeEach(() => truncateAll(migrator));
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  /** A member of the school with a role holding these permissions. */
  async function member(schoolId: string, permissions: string[], options: { verified?: boolean } = {}) {
    const user = await fixtures.user(options);
    const membership = await fixtures.schoolMember(user.id, schoolId, permissions);
    const { schoolRoleId } = await prisma.schoolRoleAssignment.findFirstOrThrow({ where: { membershipId: membership.id } });
    return { userId: user.id, email: user.email, membershipId: membership.id, roleId: schoolRoleId };
  }

  async function staffMember(schoolId: string, permissions = [CREATE]) {
    const m = await member(schoolId, permissions);
    const staff = await prisma.staff.create({ data: { schoolId, firstName: 'Ama', lastName: 'Mensah', userId: m.userId } });
    return { ...m, staffId: staff.id };
  }
  type Requester = Awaited<ReturnType<typeof staffMember>>;

  async function world(name = 'Bright Academy') {
    const { id } = await fixtures.school(name);
    return { id, requester: await staffMember(id), first: await member(id, [APPROVE, REJECT]), second: await member(id, [APPROVE, REJECT]) };
  }
  type World = Awaited<ReturnType<typeof world>>;
  const grant = (schoolId: string, schoolRoleId: string, permission: string) => prisma.schoolRolePermission.create({ data: { schoolId, schoolRoleId, permission } });
  const revoke = (schoolRoleId: string, permission: string) => prisma.schoolRolePermission.deleteMany({ where: { schoolRoleId, permission } });
  /** Takes approval away from the school's two approvers. */
  const withoutApprovers = async (w: World) => {
    for (const m of [w.first, w.second]) await revoke(m.roleId, APPROVE);
  };

  /** A workflow of this many levels. Who may decide them is a matter of permissions alone. */
  async function workflow(w: World, levels = 2, activate = true) {
    const version = (await prisma.procurementWorkflowVersion.count({ where: { schoolId: w.id } })) + 1;
    const row = await prisma.procurementWorkflowVersion.create({ data: { schoolId: w.id, version } });
    for (let position = 1; position <= levels; position++) {
      await prisma.procurementWorkflowLevel.create({ data: { schoolId: w.id, versionId: row.id, position, name: `Level ${position}` } });
    }
    if (activate) {
      await prisma.procurementWorkflowVersion.updateMany({ where: { schoolId: w.id, isActive: true }, data: { isActive: false } });
      await prisma.procurementWorkflowVersion.update({ where: { id: row.id }, data: { isActive: true, activatedAt: new Date() } });
    }
    return row.id;
  }

  const draft = (w: World, who: Requester = w.requester) =>
    prisma.procurementRequest.create({ data: { schoolId: w.id, requesterStaffId: who.staffId, requesterUserId: who.userId, reason: 'Term supplies', currency: 'GHS' } });
  const line = (w: World, requestId: string, position = 1, extra: object = {}) =>
    prisma.procurementRequestLine.create({ data: { schoolId: w.id, requestId, position, description: 'Chalk', unit: 'box', quantity: '2', ...extra } });
  async function drafted(w: World) {
    const request = await draft(w);
    await line(w, request.id);
    return request;
  }
  const update = (id: string, data: object) => prisma.procurementRequest.update({ where: { id }, data });
  const submit = (id: string, versionId: string) => update(id, { status: 'SUBMITTED', workflowVersionId: versionId, currentLevel: 1, submittedAt: new Date() });
  const decide = (w: World, requestId: string, level: number, by: { userId: string }, decision: 'APPROVED' | 'REJECTED' = 'APPROVED', comment?: string) =>
    prisma.procurementDecision.create({ data: { schoolId: w.id, requestId, level, decision, comment, decidedByUserId: by.userId } });
  async function submitted(w: World, levels?: number) {
    const versionId = await workflow(w, levels);
    const request = await drafted(w);
    await submit(request.id, versionId);
    return { id: request.id, versionId };
  }

  describe('requesters and reference numbers', () => {
    it('numbers each school’s requests in turn at draft creation, whatever the caller sends', async () => {
      const [one, two] = [await world('One'), await world('Two')];
      const numbers = await Promise.all(Array.from({ length: 5 }, async () => (await draft(one)).number));
      expect(numbers.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
      expect((await draft(two)).number).toBe(1);
      const forced = await prisma.procurementRequest.create({ data: { schoolId: one.id, number: 99, requesterStaffId: one.requester.staffId, requesterUserId: one.requester.userId, reason: 'x', currency: 'GHS' } });
      expect(forced.number).toBe(6);
      await expect(update(forced.id, { number: 1 })).rejects.toThrow(/keeps its number/);
    });

    it('takes a draft only from an active staff member raising their own', async () => {
      const w = await world();
      const colleague = await staffMember(w.id);
      const asSomeoneElse = { ...w.requester, userId: colleague.userId };
      await expect(draft(w, asSomeoneElse)).rejects.toThrow(/active staff member/);
      await prisma.staff.update({ where: { id: w.requester.staffId }, data: { status: 'INACTIVE' } });
      await expect(draft(w)).rejects.toThrow(/active staff member/);
      await prisma.schoolMembership.update({ where: { id: colleague.membershipId }, data: { status: 'SUSPENDED' } });
      await expect(draft(w, colleague)).rejects.toThrow(/active staff member/);
    });

    it('cannot be created already submitted or decided', async () => {
      const w = await world();
      const versionId = await workflow(w);
      await expect(prisma.procurementRequest.create({
        data: { schoolId: w.id, requesterStaffId: w.requester.staffId, requesterUserId: w.requester.userId, reason: 'x', currency: 'GHS', status: 'APPROVED', workflowVersionId: versionId, currentLevel: 2, submittedAt: new Date(), decidedAt: new Date() },
      })).rejects.toThrow(/starts as a draft/);
    });
  });

  describe('submission', () => {
    it('needs a line, the active workflow and an active requester', async () => {
      const w = await world();
      const inactive = await workflow(w, 1, false);
      const empty = await draft(w);
      const versionId = await workflow(w);
      await expect(submit(empty.id, versionId)).rejects.toThrow(/at least one line/);
      await line(w, empty.id);
      await expect(submit(empty.id, inactive)).rejects.toThrow(/active approval workflow/);
      await prisma.staff.update({ where: { id: w.requester.staffId }, data: { status: 'LEFT' } });
      await expect(submit(empty.id, versionId)).rejects.toThrow(/active staff member/);
    });

    it('is refused, with the reason, when nobody but the requester may approve', async () => {
      const w = await world();
      await withoutApprovers(w);
      await grant(w.id, w.requester.roleId, APPROVE);
      const versionId = await workflow(w);
      const request = await drafted(w);
      await expect(submit(request.id, versionId)).rejects.toThrow(/nobody other than the requester has permission to approve/);
      await grant(w.id, w.first.roleId, APPROVE);
      await submit(request.id, versionId);
    });

    it('counts only approvers who can act: permission, active membership, active account and verified address', async () => {
      const w = await world();
      await withoutApprovers(w);
      const suspended = await member(w.id, [APPROVE]);
      await prisma.schoolMembership.update({ where: { id: suspended.membershipId }, data: { status: 'SUSPENDED' } });
      const closed = await member(w.id, [APPROVE]);
      await prisma.user.update({ where: { id: closed.userId }, data: { status: 'DEACTIVATED' } });
      await member(w.id, [APPROVE], { verified: false });
      const versionId = await workflow(w);
      const request = await drafted(w);
      // Rejection permission alone (first and second still hold it) does not make an approver.
      await expect(submit(request.id, versionId)).rejects.toThrow(/permission to approve/);
      const able = await member(w.id, [APPROVE]);
      await submit(request.id, versionId);
      await decide(w, request.id, 1, able);
    });

    it('does not count another school’s approvers', async () => {
      const [w, other] = [await world('Mine'), await world('Theirs')];
      await withoutApprovers(w);
      const versionId = await workflow(w);
      const request = await drafted(w);
      await expect(submit(request.id, versionId)).rejects.toThrow(/permission to approve/);
      await grant(w.id, w.first.roleId, APPROVE);
      await submit(request.id, versionId);
      await expect(decide(w, request.id, 1, other.first)).rejects.toThrow(/does not have permission/);
    });
  });

  describe('decisions', () => {
    it('go level by level, and any one holder of the permission clears a level', async () => {
      const w = await world();
      const { id } = await submitted(w);
      await expect(decide(w, id, 2, w.second)).rejects.toThrow(/in order/);
      await expect(update(id, { currentLevel: 2 })).rejects.toThrow(/only as its decisions allow/);
      await expect(update(id, { status: 'APPROVED', decidedAt: new Date() })).rejects.toThrow(/only as its decisions allow/);
      await decide(w, id, 1, w.second);
      await expect(update(id, { status: 'APPROVED', decidedAt: new Date() })).rejects.toThrow(/only as its decisions allow/);
      await update(id, { currentLevel: 2 });
      await expect(decide(w, id, 1, w.first)).rejects.toThrow(/in order/);
      await decide(w, id, 2, w.first);
      await update(id, { status: 'APPROVED', decidedAt: new Date() });
      await expect(decide(w, id, 2, w.second)).rejects.toThrow(/only a submitted request/);
      await expect(update(id, { status: 'CANCELLED', decidedAt: null, cancelledAt: new Date() })).rejects.toThrow(/closed request/);
    });

    it('may all be made by the same person, one level after another', async () => {
      const w = await world();
      const { id } = await submitted(w, 3);
      for (const level of [1, 2, 3]) {
        await decide(w, id, level, w.first);
        await update(id, level < 3 ? { currentLevel: level + 1 } : { status: 'APPROVED', decidedAt: new Date() });
      }
      expect(await prisma.procurementDecision.count({ where: { requestId: id, decidedByUserId: w.first.userId } })).toBe(3);
    });

    it('are never the requester’s own, and keep approving and rejecting apart', async () => {
      const w = await world();
      await grant(w.id, w.requester.roleId, APPROVE);
      await grant(w.id, w.requester.roleId, REJECT);
      const approveOnly = await member(w.id, [APPROVE]);
      const rejectOnly = await member(w.id, [REJECT]);
      const neither = await member(w.id, [CREATE]);
      const { id } = await submitted(w);
      await expect(decide(w, id, 1, w.requester)).rejects.toThrow(/own request/);
      await expect(decide(w, id, 1, w.requester, 'REJECTED', 'No')).rejects.toThrow(/own request/);
      await expect(decide(w, id, 1, neither)).rejects.toThrow(/does not have permission/);
      await expect(decide(w, id, 1, rejectOnly)).rejects.toThrow(/does not have permission/);
      await expect(decide(w, id, 1, approveOnly, 'REJECTED', 'No')).rejects.toThrow(/does not have permission/);
      await decide(w, id, 1, rejectOnly, 'REJECTED', 'No');
    });

    it('follow the permission as it stands when the decision is made', async () => {
      const w = await world();
      const { id } = await submitted(w);
      const later = await member(w.id, []);
      await expect(decide(w, id, 1, later)).rejects.toThrow(/does not have permission/);
      await grant(w.id, later.roleId, APPROVE);
      await decide(w, id, 1, later);
      await update(id, { currentLevel: 2 });
      await prisma.schoolMembership.update({ where: { id: w.first.membershipId }, data: { status: 'ENDED' } });
      await revoke(w.second.roleId, APPROVE);
      for (const gone of [w.first, w.second]) await expect(decide(w, id, 2, gone)).rejects.toThrow(/does not have permission/);
    });

    it('record one outcome per level, even when two approvers act at once', async () => {
      const w = await world();
      const { id } = await submitted(w);
      const results = await Promise.allSettled([decide(w, id, 1, w.first), decide(w, id, 1, w.second, 'REJECTED', 'No')]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await prisma.procurementDecision.count({ where: { requestId: id } })).toBe(1);
    });

    it('need a comment to reject, and a rejection ends the request', async () => {
      const w = await world();
      const { id } = await submitted(w);
      await expect(decide(w, id, 1, w.first, 'REJECTED', '  ')).rejects.toThrow(/comment_check/);
      await decide(w, id, 1, w.first, 'REJECTED', 'Not this term');
      await expect(update(id, { currentLevel: 2 })).rejects.toThrow(/only as its decisions allow/);
      await update(id, { status: 'REJECTED', decidedAt: new Date() });
      await expect(decide(w, id, 1, w.first)).rejects.toThrow(/only a submitted request/);
    });

    it('cannot be changed or removed, by the application or anyone else', async () => {
      const w = await world();
      const { id } = await submitted(w);
      const row = await decide(w, id, 1, w.first);
      await expect(prisma.procurementDecision.update({ where: { id: row.id }, data: { comment: 'edited' } })).rejects.toThrow(/permission denied/);
      await expect(prisma.procurementDecision.delete({ where: { id: row.id } })).rejects.toThrow(/permission denied/);
      await expect(migrator.query('DELETE FROM procurement_decisions WHERE id = $1', [row.id])).rejects.toThrow(/cannot be changed or deleted/);
    });
  });

  describe('history', () => {
    it('freezes a submitted request and its lines, and never deletes a request', async () => {
      const w = await world();
      const versionId = await workflow(w);
      const request = await drafted(w);
      const spare = await drafted(w);
      await update(request.id, { reason: 'Edited while a draft' });
      await submit(request.id, versionId);
      const { id: lineId } = await prisma.procurementRequestLine.findFirstOrThrow({ where: { requestId: request.id } });
      const moved = await prisma.procurementRequestLine.findFirstOrThrow({ where: { requestId: spare.id } });

      await expect(update(request.id, { reason: 'Changed' })).rejects.toThrow(/submitted request cannot be changed/);
      await expect(update(request.id, { status: 'DRAFT', workflowVersionId: null, currentLevel: null, submittedAt: null })).rejects.toThrow(/cannot be changed/);
      await expect(line(w, request.id, 2)).rejects.toThrow(/lines of a submitted request/);
      await expect(prisma.procurementRequestLine.update({ where: { id: lineId }, data: { quantity: '9' } })).rejects.toThrow(/lines of a submitted request/);
      await expect(prisma.procurementRequestLine.delete({ where: { id: lineId } })).rejects.toThrow(/lines of a submitted request/);
      await expect(prisma.procurementRequestLine.update({ where: { id: moved.id }, data: { requestId: request.id, position: 2 } })).rejects.toThrow(/stays on its request/);
      await expect(prisma.procurementRequest.delete({ where: { id: spare.id } })).rejects.toThrow(/cancelled, not deleted/);
      await update(request.id, { status: 'CANCELLED', cancelledAt: new Date() });
      await update(spare.id, { status: 'CANCELLED', cancelledAt: new Date() });
    });

    it('seals an activated workflow and keeps pending requests on the version they were submitted under', async () => {
      const w = await world();
      const { id, versionId } = await submitted(w);
      const level = await prisma.procurementWorkflowLevel.findFirstOrThrow({ where: { versionId, position: 1 } });
      await expect(prisma.procurementWorkflowLevel.update({ where: { id: level.id }, data: { name: 'x' } })).rejects.toThrow(/activated workflow/);
      await expect(prisma.procurementWorkflowLevel.create({ data: { schoolId: w.id, versionId, position: 3, name: 'Extra' } })).rejects.toThrow(/activated workflow/);
      await expect(prisma.procurementWorkflowLevel.delete({ where: { id: level.id } })).rejects.toThrow(/activated workflow/);
      await expect(prisma.procurementWorkflowVersion.delete({ where: { id: versionId } })).rejects.toThrow(/cannot be deleted/);

      const replacement = await workflow(w, 1);
      expect((await prisma.procurementRequest.findUniqueOrThrow({ where: { id } })).workflowVersionId).toBe(versionId);
      await expect(update(id, { workflowVersionId: replacement })).rejects.toThrow(/cannot be changed/);
      // Still two levels, as submitted, though the workflow now in force has one.
      await decide(w, id, 1, w.first);
      await expect(update(id, { status: 'APPROVED', decidedAt: new Date() })).rejects.toThrow(/only as its decisions allow/);
      await update(id, { currentLevel: 2 });
    });

    it('activates only a complete workflow, and only one at a time', async () => {
      const w = await world();
      const activate = (id: string) => prisma.procurementWorkflowVersion.update({ where: { id }, data: { isActive: true, activatedAt: new Date() } });
      await expect(activate(await workflow(w, 0, false))).rejects.toThrow(/levels numbered from 1/);
      await workflow(w);
      await expect(activate(await workflow(w, 1, false))).rejects.toThrow(/Unique constraint/);
    });
  });

  describe('changes made at the same moment', () => {
    /** Runs `second` while `first` is done but not yet committed, then commits, and returns how `second` ended. */
    async function during(first: [string, unknown[]], second: [string, unknown[]]) {
      const [one, two] = [await connectMigrator(), await connectMigrator()];
      try {
        await one.query('BEGIN');
        await one.query(...first);
        const outcome = two.query(...second).then(() => 'accepted', (error: Error) => error.message);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await one.query('COMMIT');
        return await outcome;
      } finally {
        await Promise.all([one.end(), two.end()]);
      }
    }

    it('cannot slip a line into a request being submitted', async () => {
      const w = await world();
      const versionId = await workflow(w);
      const request = await drafted(w);
      const outcome = await during(
        [`UPDATE procurement_requests SET status = 'SUBMITTED', workflow_version_id = $2, current_level = 1, submitted_at = now() WHERE id = $1`, [request.id, versionId]],
        [`INSERT INTO procurement_request_lines (id, school_id, request_id, position, description, unit, quantity, updated_at) VALUES (gen_random_uuid(), $1, $2, 2, 'Late', 'box', 1, now())`, [w.id, request.id]],
      );
      expect(outcome).toMatch(/lines of a submitted request/);
    });

    it('cannot slip a level into a workflow being activated', async () => {
      const w = await world();
      const versionId = await workflow(w, 1, false);
      expect(await during(
        [`UPDATE procurement_workflow_versions SET is_active = true, activated_at = now() WHERE id = $1`, [versionId]],
        [`INSERT INTO procurement_workflow_levels (id, school_id, version_id, position, name) VALUES (gen_random_uuid(), $1, $2, 2, 'Late')`, [w.id, versionId]],
      )).toMatch(/activated workflow/);
      expect(await prisma.procurementWorkflowLevel.count({ where: { versionId } })).toBe(1);
    });
  });

  describe('integrity', () => {
    it('refuses empty or impossible values', async () => {
      const w = await world();
      const request = await draft(w);
      await expect(line(w, request.id, 1, { quantity: '0' })).rejects.toThrow(/quantity_check/);
      await expect(line(w, request.id, 1, { estimatedUnitCost: '-1' })).rejects.toThrow(/cost_check/);
      await expect(line(w, request.id, 1, { description: ' ' })).rejects.toThrow(/text_check/);
      expect((await line(w, request.id, 1, { estimatedUnitCost: '12.50' })).estimatedUnitCost?.toFixed(2)).toBe('12.50');
    });

    it('cannot link one school’s records to another’s', async () => {
      const [mine, theirs] = [await world('Mine'), await world('Theirs')];
      const request = await draft(mine);
      const item = await prisma.procurementItem.create({ data: { schoolId: theirs.id, name: 'Chalk', nameKey: 'chalk', unit: 'box' } });
      const category = await prisma.procurementCategory.create({ data: { schoolId: theirs.id, name: 'Stationery', nameKey: 'stationery' } });
      const department = await prisma.staffDepartment.create({ data: { schoolId: theirs.id, name: 'Science', nameKey: 'science' } });
      const version = await prisma.procurementWorkflowVersion.create({ data: { schoolId: theirs.id, version: 1 } });
      const foreign = /[Ff]oreign key/;
      await expect(line(mine, request.id, 1, { itemId: item.id })).rejects.toThrow(foreign);
      await expect(prisma.procurementItem.create({ data: { schoolId: mine.id, categoryId: category.id, name: 'Pen', nameKey: 'pen', unit: 'each' } })).rejects.toThrow(foreign);
      await expect(update(request.id, { departmentId: department.id })).rejects.toThrow(foreign);
      await expect(prisma.procurementWorkflowLevel.create({ data: { schoolId: mine.id, versionId: version.id, position: 1, name: 'One' } })).rejects.toThrow(foreign);
      await expect(line(theirs, request.id)).rejects.toThrow(foreign);
    });

    it('keeps records that requests and decisions refer to', async () => {
      const w = await world();
      const admin = await member(w.id, permissionCatalog.list('SCHOOL').map((p) => p.key));
      const client = as(app, await login(app, admin.email));
      const approverStaff = await staffMember(w.id, [APPROVE]);
      const bystander = await staffMember(w.id, [APPROVE]);
      const department = await prisma.staffDepartment.create({ data: { schoolId: w.id, name: 'Science', nameKey: 'science' } });
      await prisma.staffDepartmentMember.create({ data: { schoolId: w.id, departmentId: department.id, staffId: w.requester.staffId } });
      const category = await prisma.procurementCategory.create({ data: { schoolId: w.id, name: 'Stationery', nameKey: 'stationery' } });
      const item = await prisma.procurementItem.create({ data: { schoolId: w.id, categoryId: category.id, name: 'Chalk', nameKey: 'chalk', unit: 'box' } });
      const request = await draft(w);
      await update(request.id, { departmentId: department.id });
      await line(w, request.id, 1, { itemId: item.id });
      await submit(request.id, await workflow(w, 1));
      await decide(w, request.id, 1, approverStaff);

      await expect(prisma.procurementItem.delete({ where: { id: item.id } })).rejects.toThrow(/[Ff]oreign key/);
      for (const staffId of [w.requester.staffId, approverStaff.staffId]) {
        const refused = await client.delete(`/schools/${w.id}/staff/${staffId}`).expect(409);
        expect(refused.body.code).toBe('STAFF_IN_USE');
      }
      const refused = await client.delete(`/schools/${w.id}/staff-departments/${department.id}`).expect(409);
      expect(refused.body.code).toBe('DEPARTMENT_IN_USE');
      // Holding the permission without having used it ties nobody down.
      await client.delete(`/schools/${w.id}/staff/${bystander.staffId}`).expect(200);
      await prisma.procurementItem.update({ where: { id: item.id }, data: { status: 'INACTIVE' } });
    });
  });

  describe('roles', () => {
    const held = (role: keyof typeof STANDARD_ROLES) => (STANDARD_ROLES[role].permissions as readonly string[]).filter((p) => p.startsWith(P)).map((p) => p.slice(P.length)).sort();

    it('give each standard role the least it needs', () => {
      const raises = ['catalogue.read', 'requests.create', 'requests.read_own'];
      expect(held('teacher')).toEqual(raises);
      expect(held('registrar')).toEqual(raises);
      expect(held('staff')).toEqual(raises);
      expect(held('bursar')).toEqual(['catalogue.manage', 'catalogue.read', 'requests.create', 'requests.read', 'requests.read_own']);
      expect(held('approver')).toEqual(['catalogue.read', 'requests.approve', 'requests.reject', 'requests.review']);
      for (const { permissions } of Object.values(STANDARD_ROLES)) for (const key of permissions) expect(permissionCatalog.has(key)).toBe(true);
    });

    it('can be invited to and assigned like the others', async () => {
      const w = await world();
      const admin = await member(w.id, permissionCatalog.list('SCHOOL').map((p) => p.key));
      const client = as(app, await login(app, admin.email));
      const roles = (await client.get(`/schools/${w.id}/member-roles`).expect(200)).body.items.map((r: { key: string }) => r.key);
      expect(roles).toEqual(['school_admin', 'teacher', 'registrar', 'bursar', 'staff', 'approver']);
      await client.post(`/schools/${w.id}/member-invitations`).send({ fullName: 'Store Keeper', email: 'keeper@example.test', role: 'staff' }).expect(201);
      await client.put(`/schools/${w.id}/members/${w.first.membershipId}/roles`).send({ roles: ['teacher', 'approver'] }).expect(204);
      const granted = await prisma.schoolRolePermission.findMany({ where: { schoolId: w.id, schoolRole: { assignments: { some: { membershipId: w.first.membershipId } } } } });
      expect(granted.map((g) => g.permission)).toEqual(expect.arrayContaining([APPROVE, CREATE]));
    });
  });

  it('is part of the full school export, which asks for no procurement permission, without another school’s records', async () => {
    const d = dataWorld(app);
    const exporter = app.get(ExportService);
    const w = await d.world();
    // Everything a full export needed before procurement existed, and nothing of procurement's.
    const exporterOnly = await d.member(w.id, permissionCatalog.list('SCHOOL').map((p) => p.key).filter((k) => !k.startsWith(P)));
    const other = await world('Rival School');
    const staff = await prisma.staff.create({ data: { schoolId: w.id, firstName: 'Kofi', lastName: 'Boateng', userId: w.admin.user.id } });
    const request = await prisma.procurementRequest.create({ data: { schoolId: w.id, requesterStaffId: staff.id, requesterUserId: w.admin.user.id, reason: 'Ours', currency: 'GHS' } });
    await draft(other);
    await prisma.auditEvent.create({ data: { type: 'PROCUREMENT_REQUEST_CHANGED', schoolId: w.id, actorUserId: w.admin.user.id, metadata: { action: 'created', requestId: request.id } } });

    const made = (await exporterOnly.client.post(`${w.base}/exports`).send({ kind: 'FULL_SCHOOL', format: 'ZIP' }).expect(201)).body;
    while (await exporter.next());
    const file = await exporterOnly.client.get(`${w.base}/exports/${made.id}/file`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(200);
    const entries = unzipSync(file.body as Buffer);
    const rows = (path: string) => new TextDecoder().decode(entries[path]).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows('data/procurement/procurement_requests.jsonl')).toEqual([expect.objectContaining({ id: request.id, reason: 'Ours', number: 1 })]);
    expect(rows('data/audit/audit_events.jsonl').map((e) => e.type)).toContain('PROCUREMENT_REQUEST_CHANGED');
  });
});
