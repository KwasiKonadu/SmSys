import { holdAccessGrant } from '../access/access-grant-lock.js';
import { Injectable } from '@nestjs/common';
import { permissionCatalog } from '../access/permission-catalog.js';
import type { Prisma } from '../generated/prisma/client.js';
import { type AssignableRoleKey, STANDARD_ROLES } from './standard-roles.js';

export const SCHOOL_ADMIN_ROLE_KEY = 'school_admin';

/**
 * Creates and maintains the standard administrator role of a school, using the
 * existing school-role tables. The role holds every school permission in the
 * catalogue, so after a release that adds permissions it is brought up to date
 * here (at appointment, and by `isCurrent` showing in the setup checklist).
 */
@Injectable()
export class SchoolRolesService {
  /** A role the school can hand out, created when first used and kept to exactly its current permissions. */
  async ensureRole(tx: Prisma.TransactionClient, schoolId: string, key: AssignableRoleKey) {
    if (key === SCHOOL_ADMIN_ROLE_KEY) return this.ensureAdministratorRole(tx, schoolId);
    await holdAccessGrant(tx, schoolId);
    const { name, permissions } = STANDARD_ROLES[key];
    const role = await tx.schoolRole.upsert({
      where: { schoolId_key: { schoolId, key } },
      create: { schoolId, key, name },
      update: {},
      select: { id: true },
    });
    await tx.schoolRolePermission.deleteMany({ where: { schoolRoleId: role.id, permission: { notIn: [...permissions] } } });
    await tx.schoolRolePermission.createMany({
      data: permissions.map((permission) => ({ schoolId, schoolRoleId: role.id, permission })),
      skipDuplicates: true,
    });
    return role;
  }

  /** Creates the role if needed and grants it every current school permission. */
  async ensureAdministratorRole(tx: Prisma.TransactionClient, schoolId: string) {
    await holdAccessGrant(tx, schoolId);
    const role = await tx.schoolRole.upsert({
      where: { schoolId_key: { schoolId, key: SCHOOL_ADMIN_ROLE_KEY } },
      create: { schoolId, key: SCHOOL_ADMIN_ROLE_KEY, name: 'School administrator' },
      update: {},
      select: { id: true },
    });
    await tx.schoolRolePermission.createMany({
      data: permissionCatalog.list('SCHOOL').map(({ key }) => ({
        schoolId,
        schoolRoleId: role.id,
        permission: key,
      })),
      skipDuplicates: true,
    });
    return role;
  }

  /** Whether the administrator role exists and holds every current school permission. */
  async isCurrent(tx: Prisma.TransactionClient, schoolId: string) {
    const role = await tx.schoolRole.findUnique({
      where: { schoolId_key: { schoolId, key: SCHOOL_ADMIN_ROLE_KEY } },
      select: { permissions: { select: { permission: true } } },
    });
    if (!role) return false;
    const held = new Set(role.permissions.map((p) => p.permission));
    return permissionCatalog.list('SCHOOL').every(({ key }) => held.has(key));
  }
}
