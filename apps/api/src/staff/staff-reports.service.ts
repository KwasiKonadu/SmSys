import { Injectable } from '@nestjs/common';
import { isoDate, notFound } from '../school-config/config-support.js';
import type { StaffQuery } from './staff-schemas.js';
import { StaffService, listSelect } from './staff.service.js';
import { csvCell, fullName, STAFF_EVENT_TYPES, StaffSupport } from './staff-support.js';
import { schoolDate } from '../school-config/business-date.js';

const EXPORT_LIMIT = 10_000;
const EXPIRY_WARNING_DAYS = 60;

/** Directory exports, summaries and history. Read-only apart from recording that a list was exported. */
@Injectable()
export class StaffReportsService {
  constructor(
    private readonly s: StaffSupport,
    private readonly staff: StaffService,
  ) {}

  async summary(schoolId: string, academicYearId?: string) {
    if (academicYearId && !(await this.s.prisma.academicYear.findFirst({ where: { id: academicYearId, schoolId }, select: { id: true } }))) {
      throw notFound('Academic year');
    }
    const documentsUntil = (await schoolDate(this.s.prisma, schoolId)).getTime() + EXPIRY_WARNING_DAYS * 86_400_000;
    const [byStatus, byType, designations, departments, documents] = await Promise.all([
      this.s.prisma.staff.groupBy({ by: ['status'], where: { schoolId }, _count: true }),
      this.s.prisma.staff.groupBy({ by: ['staffType'], where: { schoolId, status: 'ACTIVE' }, _count: true }),
      this.s.prisma.staffDesignation.findMany({ where: { schoolId }, select: { id: true, name: true, _count: { select: { staff: { where: { status: 'ACTIVE' } } } } }, orderBy: { name: 'asc' } }),
      this.s.prisma.staffDepartment.findMany({
        where: { schoolId }, orderBy: { name: 'asc' },
        select: { id: true, name: true, status: true, members: { where: { staff: { status: 'ACTIVE' } }, select: { staff: { select: { staffType: true } } } } },
      }),
      this.s.prisma.staffDocument.count({
        where: { schoolId, removedAt: null, staff: { status: 'ACTIVE' }, expiresOn: { lte: new Date(documentsUntil) } },
      }),
    ]);
    const unassigned = await this.s.prisma.staff.count({ where: { schoolId, status: 'ACTIVE', designationId: null } });

    let teaching: null | {
      teachers: number; openAssignments: number; offeringsWithoutTeacher: number;
      load: { staffId: string; name: string; classes: number; subjects: number; offerings: number }[];
    } = null;
    if (academicYearId) {
      const [assignments, offerings] = await Promise.all([
        this.s.prisma.teachingAssignment.findMany({
          where: { schoolId, academicYearId, endedOn: null },
          select: { staffId: true, unitId: true, offeringId: true, offering: { select: { subjectId: true } }, staff: { select: { firstName: true, otherNames: true, lastName: true } } },
        }),
        this.s.prisma.subjectOffering.findMany({
          where: { schoolId, unit: { status: 'ACTIVE', OR: [{ academicYearId }, { academicYearId: null }] }, subject: { status: 'ACTIVE' } },
          select: { id: true },
        }),
      ]);
      const staffed = new Set(assignments.map((a) => a.offeringId).filter(Boolean));
      const load = new Map<string, { staffId: string; name: string; classes: Set<string>; subjects: Set<string>; offerings: number }>();
      for (const a of assignments) {
        const entry = load.get(a.staffId) ?? { staffId: a.staffId, name: fullName(a.staff), classes: new Set(), subjects: new Set(), offerings: 0 };
        entry.classes.add(a.unitId);
        if (a.offering) { entry.subjects.add(a.offering.subjectId); entry.offerings += 1; }
        load.set(a.staffId, entry);
      }
      teaching = {
        teachers: load.size,
        openAssignments: assignments.length,
        offeringsWithoutTeacher: offerings.filter((o) => !staffed.has(o.id)).length,
        load: [...load.values()]
          .map((l) => ({ staffId: l.staffId, name: l.name, classes: l.classes.size, subjects: l.subjects.size, offerings: l.offerings }))
          .sort((a, b) => b.offerings - a.offerings || a.name.localeCompare(b.name)),
      };
    }
    return {
      byStatus: byStatus.map((r) => ({ status: r.status, count: r._count })),
      byType: byType.map((r) => ({ staffType: r.staffType, count: r._count })),
      byDesignation: [...designations.map((d) => ({ id: d.id, name: d.name, count: d._count.staff })), ...(unassigned ? [{ id: null, name: 'No designation', count: unassigned }] : [])],
      byDepartment: departments.map((d) => ({
        id: d.id, name: d.name, status: d.status, count: d.members.length,
        teaching: d.members.filter((m) => m.staff.staffType === 'TEACHING').length,
        nonTeaching: d.members.filter((m) => m.staff.staffType === 'NON_TEACHING').length,
      })),
      documentsExpiringSoon: documents,
      expiryWarningDays: EXPIRY_WARNING_DAYS,
      teaching,
    };
  }

  async history(schoolId: string, q: { limit: number; staffId?: string }) {
    const events = await this.s.prisma.auditEvent.findMany({
      where: { schoolId, type: { in: [...STAFF_EVENT_TYPES] }, ...(q.staffId && { metadata: { path: ['staffId'], equals: q.staffId } }) },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: q.limit,
      select: { id: true, type: true, occurredAt: true, metadata: true, actor: { select: { id: true, fullName: true } } },
    });
    return { events };
  }

  /** The directory, filtered like the list, as CSV. Cells that could run as formulas are neutralised. */
  async exportCsv(schoolId: string, actorUserId: string, q: StaffQuery) {
    const rows = await this.s.prisma.staff.findMany({
      where: this.staff.where(schoolId, q),
      select: { ...listSelect, town: true, region: true, dateLeft: true, nationality: true },
      orderBy: this.staff.orderBy(q.sort),
      take: EXPORT_LIMIT,
    });
    const header = ['Staff number', 'First name', 'Other names', 'Last name', 'Gender', 'Category', 'Designation', 'Departments', 'Status', 'Email', 'Phone', 'Town', 'Region', 'Date joined', 'Date left', 'Has account'];
    const lines = rows.map((r) =>
      [
        r.staffNumber, r.firstName, r.otherNames, r.lastName, r.gender?.toLowerCase(), r.staffType === 'TEACHING' ? 'Teaching' : 'Non-teaching',
        r.designation?.name, r.departments.map((d) => d.department.name).sort().join('; '), r.status.toLowerCase(), r.email, r.phone, r.town, r.region,
        r.dateJoined && isoDate(r.dateJoined), r.dateLeft && isoDate(r.dateLeft), r.userId ? 'yes' : 'no',
      ].map(csvCell).join(','),
    );
    await this.s.write(schoolId, (tx) =>
      this.s.record(tx, 'STAFF_CHANGED', schoolId, actorUserId, {
        action: 'exported', rows: rows.length, filters: JSON.parse(JSON.stringify({ ...q, page: undefined, pageSize: undefined })),
      }),
    );
    return '\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
  }
}
