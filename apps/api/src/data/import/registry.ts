import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { SchoolPermissionKey } from '../../access/permission-catalog.js';
import { AuthorizationService } from '../../access/authorization.service.js';
import type { SchoolContext } from '../../access/school-context.js';
import { AttendancePermissions as A } from '../../access/permissions/attendance.permissions.js';
import type { ImportType } from '../../generated/prisma/enums.js';
import type { Adapter } from './adapter.js';
import { AcademicAdapters } from './adapters/academic.js';
import { FinanceAdapters } from './adapters/finance.js';
import { PeopleAdapters } from './adapters/people.js';
import type { ImportOptions } from './fields.js';

@Injectable()
export class ImportRegistry {
  private byType?: Map<ImportType, Adapter>;

  constructor(
    private readonly people: PeopleAdapters,
    private readonly finance: FinanceAdapters,
    private readonly academic: AcademicAdapters,
    private readonly authorization: AuthorizationService,
  ) {}

  all(): Adapter[] {
    this.byType ??= new Map([...this.people.list(), ...this.academic.list(), ...this.finance.list()].map((a) => [a.type, a]));
    return [...this.byType.values()];
  }

  get(type: ImportType) {
    this.all();
    const adapter = this.byType!.get(type);
    if (!adapter) throw new NotFoundException('Unknown import type');
    return adapter;
  }

  /** What the underlying records demand, over and above the right to work with imports. */
  required(adapter: Adapter, options: ImportOptions): SchoolPermissionKey[] {
    return adapter.type === 'ATTENDANCE' && options.submitRegisters ? [...adapter.permissions, A.SUBMIT] : adapter.permissions;
  }

  async missing(school: SchoolContext, permissions: SchoolPermissionKey[]) {
    const held = (await this.authorization.getSchoolPermissions(school)) as Set<string>;
    return permissions.filter((p) => !held.has(p));
  }

  async assertAllowed(school: SchoolContext, adapter: Adapter, options: ImportOptions) {
    const missing = await this.missing(school, this.required(adapter, options));
    if (missing.length) throw new ForbiddenException(`This import also needs the permission(s): ${missing.join(', ')}`);
  }
}
