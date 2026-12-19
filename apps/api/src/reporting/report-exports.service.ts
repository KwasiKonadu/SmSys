import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { SchoolContext } from '../access/school-context.js';
import { ExportService } from '../data/export/export.service.js';
import { conflict } from '../school-config/config-support.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ReportFilters } from './filters.js';
import { ReportingService, type Selection } from './reporting.service.js';

export const REPORT_PREFIX = 'report:';
interface Stored extends Selection { columns?: string[]; reach: string }

/**
 * Reports as files, through the one export service: the same queue, private storage, size and row limits,
 * expiry, formula protection and audit. This only says who may and what the rows are.
 */
@Injectable()
export class ReportExportsService implements OnModuleInit {
  constructor(
    private readonly exports: ExportService,
    private readonly reporting: ReportingService,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit() {
    const keyOf = (kind: string) => kind.slice(REPORT_PREFIX.length);
    this.exports.registerSource(REPORT_PREFIX, {
      label: (kind) => this.reporting.all().find((d) => d.key === keyOf(kind))?.name ?? kind,
      missing: async (school, kind) => this.reporting.missing(await this.reporting.held(school), this.reporting.definition(keyOf(kind)), true),
      filtersOf: (stored) => (stored as unknown as Stored).filters,
      // A file made with a wider view than the person now has must not be handed to them.
      mayRead: async (school, kind, stored) => {
        const now = await this.reporting.reach(school, this.reporting.definition(keyOf(kind)));
        return now === 'all' || now === (stored as unknown as Stored).reach;
      },
      fileNote: (db, school, kind, stored) => this.reporting.fileNote(db, school, keyOf(kind), (stored as unknown as Stored).filters),
      rows: (db, school, kind, stored, max) => this.reporting.table(db, school, keyOf(kind), stored as unknown as Stored, max),
    });
  }

  async request(school: SchoolContext, key: string, input: Selection & { format: 'CSV' | 'XLSX'; columns?: string[] }) {
    const { d } = await this.reporting.allowed(school, key, true);
    const filters: ReportFilters = await this.reporting.fixDates(school, d, await this.reporting.checkFilters(school.schoolId, d, input.filters));
    this.reporting.checkSelection(d, input);
    const stored: Stored = { filters, sort: input.sort, direction: input.direction, columns: input.columns, reach: await this.reporting.reach(school, d) };
    return this.exports.queue(school, REPORT_PREFIX + key, input.format, JSON.parse(JSON.stringify(stored)) as Record<string, never>, { filters, full: false });
  }

  /** This person's own report files. */
  async list(school: SchoolContext) {
    return { items: (await this.exports.list(school.schoolId, { page: 1, pageSize: 20 }, { requestedByUserId: school.userId, kind: { startsWith: REPORT_PREFIX } })).items };
  }

  async download(school: SchoolContext, id: string) {
    const own = await this.prisma.exportJob.findFirst({ where: { id, schoolId: school.schoolId, requestedByUserId: school.userId, kind: { startsWith: REPORT_PREFIX } }, select: { id: true } });
    if (!own) throw conflict('EXPORT_NOT_AVAILABLE', 'This file is not available');
    return this.exports.download(school, id);
  }
}
