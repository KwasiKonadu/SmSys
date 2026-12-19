import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { SchoolContext } from './school-context.js';

/**
 * Reference for school-scoped data access: every query takes the verified
 * `SchoolContext` and filters by its `schoolId`. Nothing here accepts a school
 * ID from the client.
 */
@Injectable()
export class AccessQueries {
  constructor(private readonly prisma: PrismaService) {}

  platformRoles() {
    return this.prisma.platformRole.findMany({
      orderBy: { key: 'asc' },
      select: {
        id: true,
        key: true,
        name: true,
        permissions: { select: { permission: true }, orderBy: { permission: 'asc' } },
      },
    });
  }

  schoolRoles(school: SchoolContext) {
    return this.prisma.schoolRole.findMany({
      where: { schoolId: school.schoolId },
      orderBy: { key: 'asc' },
      select: {
        id: true,
        key: true,
        name: true,
        permissions: { select: { permission: true }, orderBy: { permission: 'asc' } },
      },
    });
  }

  schoolMembers(school: SchoolContext) {
    return this.prisma.schoolMembership.findMany({
      where: { schoolId: school.schoolId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        status: true,
        school: { select: { primaryAdministratorUserId: true } },
        user: { select: { id: true, fullName: true, email: true } },
        roleAssignments: { select: { schoolRole: { select: { key: true, name: true } } } },
      },
    });
  }
}
