import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { conflict, SchoolConfigService } from '../school-config/config-support.js';
import type { WorkflowDraft } from './workflow-schemas.js';

type Tx = Prisma.TransactionClient;

const include = {
  levels: { orderBy: { position: 'asc' }, select: { position: true, name: true } },
  _count: { select: { requests: true } },
} satisfies Prisma.ProcurementWorkflowVersionInclude;

const stale = () => conflict('STALE_UPDATE', 'The workflow was changed by someone else since you opened it. Reload and try again.');

/**
 * A school's approval workflow. A version is a draft until it is activated and never changes afterwards, so a
 * change is always a new version; requests already submitted stay on the one they were submitted under.
 */
@Injectable()
export class WorkflowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SchoolConfigService,
  ) {}

  private record(tx: Tx, schoolId: string, userId: string, action: string, version: { id: string; version: number }, extra: Record<string, Prisma.InputJsonValue | null> = {}) {
    return this.config.record(tx, 'PROCUREMENT_WORKFLOW_CHANGED', schoolId, userId, { action, versionId: version.id, version: version.version, ...extra });
  }

  async get(schoolId: string) {
    const rows = await this.prisma.procurementWorkflowVersion.findMany({ where: { schoolId }, include, orderBy: { version: 'desc' } });
    const creators = [...new Set(rows.flatMap((r) => (r.createdByUserId ? [r.createdByUserId] : [])))];
    const names = new Map((await this.prisma.user.findMany({ where: { id: { in: creators } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
    const versions = rows.map((r) => ({
      id: r.id, version: r.version, levels: r.levels, activatedAt: r.activatedAt, createdAt: r.createdAt,
      createdBy: names.get(r.createdByUserId ?? '') ?? null, requests: r._count.requests, isActive: r.isActive,
    }));
    return {
      active: versions.find((v) => v.isActive) ?? null,
      draft: versions.find((v) => !v.activatedAt) ?? null,
      previous: versions.filter((v) => v.activatedAt && !v.isActive),
    };
  }

  private async removeDrafts(tx: Tx, schoolId: string) {
    const drafts = await tx.procurementWorkflowVersion.findMany({ where: { schoolId, activatedAt: null }, select: { id: true } });
    const ids = drafts.map((d) => d.id);
    await tx.procurementWorkflowLevel.deleteMany({ where: { schoolId, versionId: { in: ids } } });
    await tx.procurementWorkflowVersion.deleteMany({ where: { schoolId, id: { in: ids } } });
  }

  private draftOf(tx: Tx, schoolId: string) {
    return tx.procurementWorkflowVersion.findFirst({ where: { schoolId, activatedAt: null }, include, orderBy: { version: 'desc' } });
  }

  /** Replaces the draft. It gets a new id each time, which is how an edit from an older copy is noticed. */
  async saveDraft(schoolId: string, userId: string, input: WorkflowDraft) {
    await this.config.write(schoolId, async (tx) => {
      const draft = await this.draftOf(tx, schoolId);
      if ((draft?.id ?? null) !== input.basedOn) throw stale();
      const first = (await tx.procurementWorkflowVersion.count({ where: { schoolId } })) === 0;
      await this.removeDrafts(tx, schoolId);
      const last = await tx.procurementWorkflowVersion.aggregate({ where: { schoolId }, _max: { version: true } });
      const made = await tx.procurementWorkflowVersion.create({ data: { schoolId, version: (last._max.version ?? 0) + 1, createdByUserId: userId } });
      await tx.procurementWorkflowLevel.createMany({ data: input.levels.map((level, i) => ({ schoolId, versionId: made.id, position: i + 1, name: level.name })) });
      await this.record(tx, schoolId, userId, first ? 'created' : 'edited', made, { levels: input.levels.map((l) => l.name) });
    });
    return this.get(schoolId);
  }

  async discardDraft(schoolId: string, userId: string, versionId: string) {
    await this.config.write(schoolId, async (tx) => {
      const draft = await this.draftOf(tx, schoolId);
      if (draft?.id !== versionId) throw stale();
      await this.removeDrafts(tx, schoolId);
      await this.record(tx, schoolId, userId, 'draft_discarded', draft);
    });
    return this.get(schoolId);
  }

  /** From here on new submissions follow this version. Nothing already submitted is touched. */
  async activate(schoolId: string, userId: string, versionId: string) {
    await this.config.write(schoolId, async (tx) => {
      const draft = await this.draftOf(tx, schoolId);
      if (draft?.id !== versionId) throw stale();
      if (draft.levels.length === 0) throw conflict('WORKFLOW_HAS_NO_LEVELS', 'A workflow needs at least one level');
      const previous = await tx.procurementWorkflowVersion.findFirst({ where: { schoolId, isActive: true }, select: { version: true } });
      await tx.procurementWorkflowVersion.updateMany({ where: { schoolId, isActive: true }, data: { isActive: false } });
      await tx.procurementWorkflowVersion.update({ where: { id: versionId }, data: { isActive: true, activatedAt: new Date() } });
      await this.record(tx, schoolId, userId, 'activated', draft, { levels: draft.levels.map((l) => l.name), replaces: previous?.version ?? null });
    });
    return this.get(schoolId);
  }
}
