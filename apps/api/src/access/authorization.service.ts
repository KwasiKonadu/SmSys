import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type PermissionKey,
  type PlatformPermissionKey,
  permissionCatalog,
  type SchoolPermissionKey,
} from './permission-catalog.js';
import { awaitingVerification } from './verified-access.js';
import { SchoolContext } from './school-context.js';

/**
 * The single place where access decisions are made. Platform and school
 * permissions come from separate tables and are evaluated separately: holding
 * one never implies the other.
 */
@Injectable()
export class AuthorizationService {
  constructor(private readonly prisma: PrismaService) {}

  async getPlatformPermissions(userId: string): Promise<Set<PermissionKey>> {
    const rows = await this.prisma.platformRolePermission.findMany({
      where: { platformRole: { assignments: { some: { userId } } } },
      select: { permission: true },
    });
    return permissionCatalog.inScope(
      rows.map((row) => row.permission),
      'PLATFORM',
    );
  }

  async hasPlatformPermission(userId: string, permission: PlatformPermissionKey) {
    return (await this.getPlatformPermissions(userId)).has(permission);
  }

  /**
   * The user's context in a school, or null unless they have an ACTIVE
   * membership there. Knowing a school's ID grants nothing.
   */
  async resolveSchoolContext(userId: string, schoolId: string) {
    const membership = await this.prisma.schoolMembership.findUnique({
      where: { userId_schoolId: { userId, schoolId } },
      select: {
        id: true,
        userId: true,
        schoolId: true,
        status: true,
        requiresVerifiedEmail: true,
        user: { select: { emailVerifiedAt: true } },
        school: { select: { status: true } },
      },
    });
    return membership?.status === 'ACTIVE' && !awaitingVerification(membership)
      ? SchoolContext.fromVerifiedMembership({ ...membership, schoolStatus: membership.school.status })
      : null;
  }

  /** The school with this address, if any. Says nothing about who may open it. */
  async schoolIdForSlug(slug: string) {
    return (await this.prisma.school.findUnique({ where: { slug }, select: { id: true } }))?.id;
  }

  /** Whether an active member is kept out only because their email address is not verified. */
  async awaitsVerification(userId: string, schoolId: string) {
    const membership = await this.prisma.schoolMembership.findUnique({
      where: { userId_schoolId: { userId, schoolId } },
      select: { status: true, requiresVerifiedEmail: true, user: { select: { emailVerifiedAt: true } } },
    });
    return membership?.status === 'ACTIVE' && awaitingVerification(membership);
  }

  async getSchoolPermissions(context: SchoolContext): Promise<Set<PermissionKey>> {
    const rows = await this.prisma.schoolRolePermission.findMany({
      where: {
        schoolId: context.schoolId,
        schoolRole: { assignments: { some: { membershipId: context.membershipId } } },
      },
      select: { permission: true },
    });
    return permissionCatalog.inScope(
      rows.map((row) => row.permission),
      'SCHOOL',
    );
  }

  async hasSchoolPermission(context: SchoolContext, permission: SchoolPermissionKey) {
    return (await this.getSchoolPermissions(context)).has(permission);
  }

  /** Everything the signed-in user can do, for the current-user endpoint. */
  async getAccessSummary(userId: string) {
    const [platformRoles, memberships] = await Promise.all([
      this.prisma.platformRole.findMany({
        where: { assignments: { some: { userId } } },
        orderBy: { key: 'asc' },
        select: { key: true, name: true, permissions: { select: { permission: true } } },
      }),
      this.prisma.schoolMembership.findMany({
        where: { userId, status: 'ACTIVE' },
        orderBy: { school: { name: 'asc' } },
        select: {
          id: true,
          requiresVerifiedEmail: true,
          user: { select: { emailVerifiedAt: true } },
          school: { select: { id: true, slug: true, name: true, status: true } },
          roleAssignments: {
            select: {
              schoolRole: {
                select: { key: true, name: true, permissions: { select: { permission: true } } },
              },
            },
          },
        },
      }),
    ]);

    const permissionsOf = (
      roles: { permissions: { permission: string }[] }[],
      scope: 'PLATFORM' | 'SCHOOL',
    ) =>
      [
        ...permissionCatalog.inScope(
          roles.flatMap((role) => role.permissions.map((p) => p.permission)),
          scope,
        ),
      ].sort();

    return {
      platform: {
        roles: platformRoles.map(({ key, name }) => ({ key, name })),
        permissions: permissionsOf(platformRoles, 'PLATFORM'),
      },
      schools: memberships.map((membership) => {
        const roles = membership.roleAssignments.map((a) => a.schoolRole);
        const waiting = awaitingVerification(membership);
        return {
          school: membership.school,
          /** The school is listed but closed to them until they verify their address. */
          emailVerificationRequired: waiting,
          membershipId: membership.id,
          roles: roles.map(({ key, name }) => ({ key, name })),
          permissions: waiting ? [] : permissionsOf(roles, 'SCHOOL'),
        };
      }),
    };
  }
}
