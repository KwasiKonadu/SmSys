import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { DepartmentStatus } from '../generated/prisma/enums.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import { assertFresh, changesOf, conflict, invalid, notFound } from '../school-config/config-support.js';
import { fullName, StaffSupport, uniqueViolation } from './staff-support.js';

interface DepartmentInput {
  name: string;
  description?: string | null;
  status?: DepartmentStatus;
  headStaffId?: string | null;
}

/**
 * Departments and designations are whatever the school names them; nothing is
 * built in and there is no hierarchy. A person may belong to several
 * departments. A designation is a job title, not a permission or an account role.
 */
@Injectable()
export class DepartmentsService {
  constructor(private readonly s: StaffSupport) {}

  async list(schoolId: string) {
    const [departments, designations] = await Promise.all([
      this.s.prisma.staffDepartment.findMany({
        where: { schoolId },
        orderBy: { name: 'asc' },
        include: { head: { select: { id: true, firstName: true, otherNames: true, lastName: true } }, _count: { select: { members: true } } },
      }),
      this.s.prisma.staffDesignation.findMany({ where: { schoolId }, orderBy: { name: 'asc' }, include: { _count: { select: { staff: true } } } }),
    ]);
    return {
      departments: departments.map((d) => ({
        id: d.id, name: d.name, description: d.description, status: d.status, memberCount: d._count.members,
        head: d.head ? { id: d.head.id, name: fullName(d.head) } : null, updatedAt: d.updatedAt,
      })),
      designations: designations.map((d) => ({ id: d.id, name: d.name, status: d.status, staffCount: d._count.staff, updatedAt: d.updatedAt })),
    };
  }

  async get(schoolId: string, id: string) {
    const department = await this.s.prisma.staffDepartment.findFirst({
      where: { id, schoolId },
      include: {
        head: { select: { id: true, firstName: true, otherNames: true, lastName: true } },
        members: {
          select: { staff: { select: { id: true, firstName: true, otherNames: true, lastName: true, staffType: true, status: true, staffNumber: true } } },
        },
      },
    });
    if (!department) throw notFound('Department');
    return {
      id: department.id, name: department.name, description: department.description, status: department.status, updatedAt: department.updatedAt,
      head: department.head ? { id: department.head.id, name: fullName(department.head) } : null,
      members: department.members
        .map((m) => ({ id: m.staff.id, name: fullName(m.staff), staffType: m.staff.staffType, status: m.staff.status, staffNumber: m.staff.staffNumber }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  private async checkHead(tx: Prisma.TransactionClient, schoolId: string, staffId: string | null | undefined) {
    if (!staffId) return;
    const head = await tx.staff.findFirst({ where: { id: staffId, schoolId }, select: { status: true } });
    if (!head) throw invalid('headStaffId', 'Choose a member of staff of this school');
    if (head.status !== 'ACTIVE') throw invalid('headStaffId', 'A department head must be active staff');
  }

  async create(schoolId: string, actorUserId: string, input: DepartmentInput) {
    let id: string;
    try {
      id = await this.s.write(schoolId, async (tx) => {
        if (await tx.staffDepartment.findFirst({ where: { schoolId, nameKey: nameKeyOf(input.name) } })) {
          throw conflict('DEPARTMENT_NAME_TAKEN', `A department called "${input.name}" already exists`);
        }
        await this.checkHead(tx, schoolId, input.headStaffId);
        const department = await tx.staffDepartment.create({
          data: { schoolId, name: input.name, nameKey: nameKeyOf(input.name), description: input.description, status: input.status, headStaffId: input.headStaffId ?? null },
        });
        if (input.headStaffId) await tx.staffDepartmentMember.create({ data: { schoolId, departmentId: department.id, staffId: input.headStaffId } });
        await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, { action: 'department_created', departmentId: department.id, name: department.name, headStaffId: input.headStaffId ?? null });
        return department.id;
      });
    } catch (error) {
      throw uniqueViolation(error, 'DEPARTMENT_NAME_TAKEN', 'A department with that name already exists');
    }
    return this.get(schoolId, id);
  }

  async update(schoolId: string, actorUserId: string, id: string, input: Partial<DepartmentInput> & { expectedUpdatedAt?: string }) {
    const { expectedUpdatedAt, ...changes } = input;
    try {
      await this.s.write(schoolId, async (tx) => {
        const before = await tx.staffDepartment.findFirst({ where: { id, schoolId } });
        if (!before) throw notFound('Department');
        assertFresh(before.updatedAt, expectedUpdatedAt);
        const data: Prisma.StaffDepartmentUncheckedUpdateInput = { ...changes };
        if (changes.name !== undefined) {
          if (await tx.staffDepartment.findFirst({ where: { schoolId, nameKey: nameKeyOf(changes.name), id: { not: id } } })) {
            throw conflict('DEPARTMENT_NAME_TAKEN', `A department called "${changes.name}" already exists`);
          }
          data.nameKey = nameKeyOf(changes.name);
        }
        if (changes.headStaffId && changes.headStaffId !== before.headStaffId) {
          await this.checkHead(tx, schoolId, changes.headStaffId);
          await tx.staffDepartmentMember.createMany({ data: [{ schoolId, departmentId: id, staffId: changes.headStaffId }], skipDuplicates: true });
        }
        const diff = changesOf(before as unknown as Record<string, unknown>, changes as Record<string, unknown>);
        if (Object.keys(diff).length === 0) return;
        await tx.staffDepartment.update({ where: { id }, data });
        await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, { action: 'department_updated', departmentId: id, name: changes.name ?? before.name, changes: diff });
      });
    } catch (error) {
      throw uniqueViolation(error, 'DEPARTMENT_NAME_TAKEN', 'A department with that name already exists');
    }
    return this.get(schoolId, id);
  }

  remove(schoolId: string, actorUserId: string, id: string) {
    return this.s.write(schoolId, async (tx) => {
      const department = await tx.staffDepartment.findFirst({ where: { id, schoolId }, include: { _count: { select: { members: true } } } });
      if (!department) throw notFound('Department');
      if (department._count.members > 0) {
        throw conflict('DEPARTMENT_IN_USE', `${department._count.members} staff belong to this department. Remove them first, or mark the department inactive.`);
      }
      if ((await tx.procurementRequest.count({ where: { schoolId, departmentId: id } })) > 0) {
        throw conflict('DEPARTMENT_IN_USE', 'This department has procurement requests. Mark it inactive instead; the history is kept.');
      }
      await tx.staffDepartment.delete({ where: { id } });
      await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, { action: 'department_deleted', departmentId: id, name: department.name });
      return { deleted: true };
    });
  }

  // --- Membership ---------------------------------------------------------

  addMember(schoolId: string, actorUserId: string, departmentId: string, staffId: string) {
    return this.s.write(schoolId, async (tx) => {
      const [department, staff] = await Promise.all([
        tx.staffDepartment.findFirst({ where: { id: departmentId, schoolId } }),
        tx.staff.findFirst({ where: { id: staffId, schoolId } }),
      ]);
      if (!department) throw notFound('Department');
      if (!staff) throw invalid('staffId', 'Choose a member of staff of this school');
      if (department.status !== 'ACTIVE') throw conflict('DEPARTMENT_INACTIVE', 'This department is inactive. Reactivate it before adding people.');
      if (staff.status !== 'ACTIVE') throw conflict('STAFF_NOT_ACTIVE', 'Only active staff can be added to a department');
      const { count } = await tx.staffDepartmentMember.createMany({ data: [{ schoolId, departmentId, staffId }], skipDuplicates: true });
      if (count > 0) {
        await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, {
          action: 'member_added', departmentId, department: department.name, staffId, name: fullName(staff),
        });
      }
      return this.get(schoolId, departmentId);
    });
  }

  removeMember(schoolId: string, actorUserId: string, departmentId: string, staffId: string) {
    return this.s.write(schoolId, async (tx) => {
      const department = await tx.staffDepartment.findFirst({ where: { id: departmentId, schoolId } });
      if (!department) throw notFound('Department');
      const member = await tx.staffDepartmentMember.findFirst({ where: { schoolId, departmentId, staffId }, include: { staff: true } });
      if (!member) throw notFound('Membership');
      await tx.staffDepartmentMember.delete({ where: { departmentId_staffId: { departmentId, staffId } } });
      const wasHead = department.headStaffId === staffId;
      if (wasHead) await tx.staffDepartment.update({ where: { id: departmentId }, data: { headStaffId: null } });
      await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, {
        action: 'member_removed', departmentId, department: department.name, staffId, name: fullName(member.staff), wasHead,
      });
      return this.get(schoolId, departmentId);
    });
  }

  /** Replaces the departments a person belongs to with exactly this set. */
  setForStaff(schoolId: string, actorUserId: string, staffId: string, departmentIds: string[]) {
    const wanted = [...new Set(departmentIds)];
    return this.s.write(schoolId, async (tx) => {
      const staff = await tx.staff.findFirst({ where: { id: staffId, schoolId } });
      if (!staff) throw notFound('Staff member');
      const departments = await tx.staffDepartment.findMany({ where: { schoolId, id: { in: wanted } } });
      if (departments.length !== wanted.length) throw invalid('departmentIds', 'Choose departments of this school');
      const current = await tx.staffDepartmentMember.findMany({ where: { schoolId, staffId }, include: { department: { select: { name: true, headStaffId: true } } } });
      const currentIds = new Set(current.map((c) => c.departmentId));
      const add = departments.filter((d) => !currentIds.has(d.id));
      const drop = current.filter((c) => !wanted.includes(c.departmentId));
      if (add.some((d) => d.status !== 'ACTIVE')) throw conflict('DEPARTMENT_INACTIVE', 'An inactive department cannot take new members');
      if (add.length && staff.status !== 'ACTIVE') throw conflict('STAFF_NOT_ACTIVE', 'Only active staff can be added to a department');
      if (add.length) await tx.staffDepartmentMember.createMany({ data: add.map((d) => ({ schoolId, departmentId: d.id, staffId })) });
      if (drop.length) {
        await tx.staffDepartmentMember.deleteMany({ where: { staffId, departmentId: { in: drop.map((d) => d.departmentId) } } });
        await tx.staffDepartment.updateMany({ where: { schoolId, headStaffId: staffId, id: { in: drop.map((d) => d.departmentId) } }, data: { headStaffId: null } });
      }
      if (add.length || drop.length) {
        await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, {
          action: 'staff_departments_set', staffId, name: fullName(staff), added: add.map((d) => d.name), removed: drop.map((d) => d.department.name),
        });
      }
      return { departmentIds: wanted };
    });
  }

  // --- Designations -------------------------------------------------------

  async createDesignation(schoolId: string, actorUserId: string, input: { name: string; status?: DepartmentStatus }) {
    try {
      return await this.s.write(schoolId, async (tx) => {
        if (await tx.staffDesignation.findFirst({ where: { schoolId, nameKey: nameKeyOf(input.name) } })) {
          throw conflict('DESIGNATION_NAME_TAKEN', `A designation called "${input.name}" already exists`);
        }
        const designation = await tx.staffDesignation.create({ data: { schoolId, name: input.name, nameKey: nameKeyOf(input.name), status: input.status } });
        await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, { action: 'designation_created', designationId: designation.id, name: designation.name });
        return designation;
      });
    } catch (error) {
      throw uniqueViolation(error, 'DESIGNATION_NAME_TAKEN', 'A designation with that name already exists');
    }
  }

  async updateDesignation(schoolId: string, actorUserId: string, id: string, input: { name?: string; status?: DepartmentStatus; expectedUpdatedAt?: string }) {
    const { expectedUpdatedAt, ...changes } = input;
    try {
      return await this.s.write(schoolId, async (tx) => {
        const before = await tx.staffDesignation.findFirst({ where: { id, schoolId } });
        if (!before) throw notFound('Designation');
        assertFresh(before.updatedAt, expectedUpdatedAt);
        const data: Prisma.StaffDesignationUncheckedUpdateInput = { ...changes };
        if (changes.name !== undefined) {
          if (await tx.staffDesignation.findFirst({ where: { schoolId, nameKey: nameKeyOf(changes.name), id: { not: id } } })) {
            throw conflict('DESIGNATION_NAME_TAKEN', `A designation called "${changes.name}" already exists`);
          }
          data.nameKey = nameKeyOf(changes.name);
        }
        const diff = changesOf(before as unknown as Record<string, unknown>, changes as Record<string, unknown>);
        if (Object.keys(diff).length === 0) return before;
        const saved = await tx.staffDesignation.update({ where: { id }, data });
        await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, { action: 'designation_updated', designationId: id, name: saved.name, changes: diff });
        return saved;
      });
    } catch (error) {
      throw uniqueViolation(error, 'DESIGNATION_NAME_TAKEN', 'A designation with that name already exists');
    }
  }

  removeDesignation(schoolId: string, actorUserId: string, id: string) {
    return this.s.write(schoolId, async (tx) => {
      const designation = await tx.staffDesignation.findFirst({ where: { id, schoolId }, include: { _count: { select: { staff: true } } } });
      if (!designation) throw notFound('Designation');
      if (designation._count.staff > 0) throw conflict('DESIGNATION_IN_USE', `${designation._count.staff} staff hold this designation. Mark it inactive instead.`);
      await tx.staffDesignation.delete({ where: { id } });
      await this.s.record(tx, 'STAFF_DEPARTMENT_CHANGED', schoolId, actorUserId, { action: 'designation_deleted', designationId: id, name: designation.name });
      return { deleted: true };
    });
  }
}
