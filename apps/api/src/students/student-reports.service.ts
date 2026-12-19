import { Injectable } from '@nestjs/common';
import { isoDate } from '../school-config/config-support.js';
import { csvCell } from '../staff/staff-support.js';
import type { StudentQuery } from './student-schemas.js';
import { listSelect, StudentsService } from './students.service.js';
import { STUDENT_EVENT_TYPES, StudentSupport } from './student-support.js';
import { schoolDate } from '../school-config/business-date.js';

const EXPORT_LIMIT = 10_000;
const EXPIRY_WARNING_DAYS = 60;

@Injectable()
export class StudentReportsService {
  constructor(
    private readonly s: StudentSupport,
    private readonly students: StudentsService,
  ) {}

  /** Counts for the school; with a year, who is placed where and who is not placed. */
  async summary(schoolId: string, academicYearId?: string) {
    const [byStatus, byGender, years] = await Promise.all([
      this.s.prisma.student.groupBy({ by: ['status'], where: { schoolId }, _count: true }),
      this.s.prisma.person.findMany({ where: { schoolId, student: { status: { in: ['ACTIVE'] } } }, select: { gender: true } }),
      this.s.prisma.academicYear.findMany({ where: { schoolId }, select: { id: true, name: true, status: true }, orderBy: { startDate: 'desc' } }),
    ]);
    const year = years.find((y) => y.id === academicYearId) ?? null;
    const gender = { FEMALE: 0, MALE: 0, OTHER: 0, UNSPECIFIED: 0 };
    for (const p of byGender) gender[p.gender ?? 'UNSPECIFIED']++;

    const soon = new Date((await schoolDate(this.s.prisma, schoolId)).getTime() + EXPIRY_WARNING_DAYS * 86_400_000);
    const documents = await this.s.prisma.studentDocument.findMany({
      where: { schoolId, removedAt: null, expiresOn: { not: null, lte: soon } },
      select: { id: true, title: true, category: true, expiresOn: true, student: { select: { id: true, person: { select: { firstName: true, lastName: true } } } } },
      orderBy: { expiresOn: 'asc' },
      take: 50,
    });

    const placement = year && (await this.placement(schoolId, year.id));
    const [noGuardian, noPrimary] = await Promise.all([
      this.s.prisma.student.count({ where: { schoolId, status: 'ACTIVE', guardians: { none: { endedOn: null } } } }),
      this.s.prisma.student.count({ where: { schoolId, status: 'ACTIVE', guardians: { none: { endedOn: null, isPrimaryContact: true } } } }),
    ]);
    return {
      years,
      year,
      byStatus: byStatus.map((r) => ({ status: r.status, count: r._count })),
      activeByGender: gender,
      activeWithoutGuardian: noGuardian,
      activeWithoutPrimaryContact: noPrimary,
      documentsExpiringSoon: documents.map((d) => ({
        id: d.id, title: d.title, category: d.category, expiresOn: isoDate(d.expiresOn!), studentId: d.student.id,
        student: `${d.student.person.firstName} ${d.student.person.lastName}`,
      })),
      expiryWarningDays: EXPIRY_WARNING_DAYS,
      placement,
    };
  }

  private async placement(schoolId: string, academicYearId: string) {
    const [perUnit, outcomes, placedIds] = await Promise.all([
      this.s.prisma.enrollment.groupBy({ by: ['unitId'], where: { schoolId, academicYearId, status: 'ACTIVE' }, _count: true }),
      this.s.prisma.enrollment.groupBy({ by: ['status'], where: { schoolId, academicYearId }, _count: true }),
      this.s.prisma.enrollment.findMany({ where: { schoolId, academicYearId, status: 'ACTIVE' }, select: { studentId: true } }),
    ]);
    const units = await this.s.prisma.structureUnit.findMany({ where: { schoolId, id: { in: perUnit.map((u) => u.unitId) } }, select: { id: true, name: true } });
    const names = new Map(units.map((u) => [u.id, u.name]));
    const unplaced = await this.s.prisma.student.count({ where: { schoolId, status: 'ACTIVE', id: { notIn: placedIds.map((p) => p.studentId) } } });
    return {
      byUnit: perUnit.map((u) => ({ unitId: u.unitId, unit: names.get(u.unitId) ?? '', count: u._count })).sort((a, b) => a.unit.localeCompare(b.unit)),
      byOutcome: outcomes.map((o) => ({ status: o.status, count: o._count })),
      activeStudentsNotEnrolled: unplaced,
    };
  }

  async history(schoolId: string, q: { limit: number; studentId?: string }) {
    const events = await this.s.prisma.auditEvent.findMany({
      where: { schoolId, type: { in: [...STUDENT_EVENT_TYPES] }, ...(q.studentId && { metadata: { path: ['studentId'], equals: q.studentId } }) },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: q.limit,
      select: { id: true, type: true, occurredAt: true, metadata: true, actor: { select: { id: true, fullName: true } } },
    });
    return { events };
  }

  /** The directory, filtered like the list, as CSV. Cells that could run as formulas are neutralised. */
  async exportCsv(schoolId: string, actorUserId: string, q: StudentQuery) {
    const rows = await this.s.prisma.student.findMany({
      where: this.students.where(schoolId, q),
      select: { ...listSelect, previousSchool: true },
      orderBy: this.students.orderBy(q.sort),
      take: EXPORT_LIMIT,
    });
    const header = ['Admission number', 'First name', 'Other names', 'Last name', 'Gender', 'Date of birth', 'Status', 'Academic year', 'Class', 'Registered', 'Email', 'Phone', 'Town', 'Previous school'];
    const lines = rows.map((r) =>
      [
        r.admissionNumber, r.person.firstName, r.person.otherNames, r.person.lastName, r.person.gender?.toLowerCase(), r.person.dateOfBirth && isoDate(r.person.dateOfBirth),
        r.status.toLowerCase(), r.enrollments.map((e) => e.year.name).join('; '), r.enrollments.map((e) => e.unit.name).join('; '),
        r.registeredOn && isoDate(r.registeredOn), r.person.email, r.person.phone, r.person.town, r.previousSchool,
      ].map(csvCell).join(','),
    );
    await this.s.write(schoolId, (tx) =>
      this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, {
        action: 'exported', rows: rows.length, filters: JSON.parse(JSON.stringify({ ...q, page: undefined, pageSize: undefined })),
      }),
    );
    return '\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
  }
}
