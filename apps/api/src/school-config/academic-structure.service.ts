import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import { assertFresh, changesOf, conflict, FROZEN_YEAR_STATUSES, invalid, notFound, SchoolConfigService } from './config-support.js';

interface UnitInput {
  kindId: string;
  name: string;
  code?: string | null;
  academicYearId?: string;
  parentIds?: string[];
  sortOrder?: number;
}

/**
 * The school's own structure: tiers it names itself ("kinds", ordered by rank)
 * and the units in them (grades, classes, streams...). A unit can sit under
 * several units of lower-ranked tiers, which gives the flexibility real schools
 * need without an arbitrary graph: links only ever point from a lower rank to a
 * higher one, so they cannot form loops. Units of year-scoped tiers belong to
 * one academic year and become read-only history when it is completed.
 */
@Injectable()
export class AcademicStructureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SchoolConfigService,
  ) {}

  async view(schoolId: string, academicYearId?: string) {
    const [kinds, units, years] = await Promise.all([
      this.prisma.structureKind.findMany({ where: { schoolId }, orderBy: [{ rank: 'asc' }, { name: 'asc' }] }),
      this.prisma.structureUnit.findMany({
        where: { schoolId, ...(academicYearId && { OR: [{ academicYearId: null }, { academicYearId }] }) },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: {
          parentLinks: { select: { parentId: true } },
          _count: { select: { childLinks: true, offerings: true } },
          academicYear: { select: { status: true } },
        },
      }),
      this.prisma.academicYear.findMany({ where: { schoolId }, select: { id: true, name: true, status: true }, orderBy: { startDate: 'desc' } }),
    ]);
    return {
      kinds: kinds.map(({ id, name, pluralName, rank, yearScoped, updatedAt }) => ({ id, name, pluralName, rank, yearScoped, updatedAt })),
      units: units.map((u) => ({
        id: u.id,
        kindId: u.kindId,
        academicYearId: u.academicYearId,
        name: u.name,
        code: u.code,
        sortOrder: u.sortOrder,
        status: u.status,
        parentIds: u.parentLinks.map((l) => l.parentId),
        childCount: u._count.childLinks,
        offeringCount: u._count.offerings,
        locked: u.academicYear ? (FROZEN_YEAR_STATUSES as readonly string[]).includes(u.academicYear.status) : false,
        updatedAt: u.updatedAt,
      })),
      years,
    };
  }

  // --- Kinds --------------------------------------------------------------

  createKind(schoolId: string, actorUserId: string, input: { name: string; pluralName?: string; rank?: number; yearScoped: boolean }) {
    return this.config.write(schoolId, async (tx) => {
      const key = nameKeyOf(input.name);
      if (await tx.structureKind.findFirst({ where: { schoolId, nameKey: key } })) {
        throw conflict('STRUCTURE_NAME_TAKEN', `A tier called "${input.name}" already exists`);
      }
      const top = await tx.structureKind.aggregate({ where: { schoolId }, _max: { rank: true } });
      const kind = await tx.structureKind.create({
        data: {
          schoolId,
          name: input.name,
          nameKey: key,
          pluralName: input.pluralName ?? `${input.name}s`,
          rank: input.rank ?? (top._max.rank ?? -1) + 1,
          yearScoped: input.yearScoped,
        },
      });
      await this.record(tx, schoolId, actorUserId, 'kind_created', kind.id, kind.name, { rank: kind.rank, yearScoped: kind.yearScoped });
      return kind;
    });
  }

  updateKind(schoolId: string, actorUserId: string, kindId: string, input: { name?: string; pluralName?: string; rank?: number; yearScoped?: boolean }) {
    return this.config.write(schoolId, async (tx) => {
      const kind = await tx.structureKind.findFirst({ where: { id: kindId, schoolId } });
      if (!kind) throw notFound('Tier');
      const next = {
        name: input.name ?? kind.name,
        pluralName: input.pluralName ?? kind.pluralName,
        rank: input.rank ?? kind.rank,
        yearScoped: input.yearScoped ?? kind.yearScoped,
      };
      if (next.name !== kind.name && (await tx.structureKind.findFirst({ where: { schoolId, nameKey: nameKeyOf(next.name), id: { not: kind.id } } }))) {
        throw conflict('STRUCTURE_NAME_TAKEN', `A tier called "${next.name}" already exists`);
      }
      if (next.yearScoped !== kind.yearScoped && (await tx.structureUnit.count({ where: { kindId } })) > 0) {
        throw conflict('TIER_IN_USE', 'Whether a tier is repeated each year cannot change once it has units');
      }
      if (next.rank !== kind.rank) await this.assertRanksStillOrdered(tx, schoolId, kind.id, next.rank);

      const diff = changesOf(kind as unknown as Record<string, unknown>, next);
      if (Object.keys(diff).length === 0) return kind;
      const saved = await tx.structureKind.update({ where: { id: kind.id }, data: { ...next, nameKey: nameKeyOf(next.name) } });
      await this.record(tx, schoolId, actorUserId, 'kind_updated', kind.id, saved.name, { changes: diff });
      return saved;
    });
  }

  removeKind(schoolId: string, actorUserId: string, kindId: string) {
    return this.config.write(schoolId, async (tx) => {
      const kind = await tx.structureKind.findFirst({ where: { id: kindId, schoolId } });
      if (!kind) throw notFound('Tier');
      const units = await tx.structureUnit.count({ where: { kindId } });
      if (units > 0) throw conflict('TIER_IN_USE', `${units} unit(s) use this tier. Remove or archive them first.`);
      await tx.structureKind.delete({ where: { id: kind.id } });
      await this.record(tx, schoolId, actorUserId, 'kind_deleted', kind.id, kind.name, {});
      return { deleted: true };
    });
  }

  // --- Units --------------------------------------------------------------

  createUnit(schoolId: string, actorUserId: string, input: UnitInput) {
    return this.config.write(schoolId, async (tx) => {
      const kind = await tx.structureKind.findFirst({ where: { id: input.kindId, schoolId } });
      if (!kind) throw invalid('kindId', 'Choose one of the school\'s tiers');

      let year: { id: string; name: string; status: string } | null = null;
      if (kind.yearScoped) {
        if (!input.academicYearId) throw invalid('academicYearId', `${kind.pluralName} are set up for one academic year at a time. Choose the year.`);
        year = await tx.academicYear.findFirst({ where: { id: input.academicYearId, schoolId }, select: { id: true, name: true, status: true } });
        if (!year) throw invalid('academicYearId', 'Choose one of the school\'s academic years');
        if ((FROZEN_YEAR_STATUSES as readonly string[]).includes(year.status)) {
          throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is ${year.status.toLowerCase()} and is kept as it was`);
        }
      } else if (input.academicYearId) {
        throw invalid('academicYearId', `${kind.pluralName} are not set up per academic year`);
      }

      await this.assertNameFree(tx, schoolId, kind.id, year?.id ?? null, input.name);
      const parents = await this.parentsFor(tx, schoolId, kind, year?.id ?? null, input.parentIds ?? []);

      const unit = await tx.structureUnit.create({
        data: {
          schoolId,
          kindId: kind.id,
          academicYearId: year?.id ?? null,
          name: input.name,
          nameKey: nameKeyOf(input.name),
          code: input.code ?? null,
          sortOrder: input.sortOrder ?? 0,
        },
      });
      await tx.structureUnitLink.createMany({ data: parents.map((p) => ({ schoolId, parentId: p.id, childId: unit.id })) });
      await this.record(tx, schoolId, actorUserId, 'unit_created', unit.id, unit.name, {
        kind: kind.name,
        academicYear: year?.name ?? null,
        parents: parents.map((p) => p.name),
      });
      return unit;
    });
  }

  updateUnit(
    schoolId: string,
    actorUserId: string,
    unitId: string,
    input: { name?: string; code?: string | null; parentIds?: string[]; sortOrder?: number; status?: 'ACTIVE' | 'ARCHIVED'; expectedUpdatedAt?: string },
  ) {
    return this.config.write(schoolId, async (tx) => {
      const unit = await tx.structureUnit.findFirst({
        where: { id: unitId, schoolId },
        include: { kind: true, academicYear: true, parentLinks: { include: { parent: { select: { name: true } } } } },
      });
      if (!unit) throw notFound('Unit');
      assertFresh(unit.updatedAt, input.expectedUpdatedAt);
      this.assertNotHistory(unit.academicYear);

      const name = input.name ?? unit.name;
      if (name !== unit.name) await this.assertNameFree(tx, schoolId, unit.kindId, unit.academicYearId, name, unit.id);

      const before = unit.parentLinks.map((l) => l.parentId).sort();
      let parentNames: string[] | undefined;
      if (input.parentIds && JSON.stringify([...new Set(input.parentIds)].sort()) !== JSON.stringify(before)) {
        const parents = await this.parentsFor(tx, schoolId, unit.kind, unit.academicYearId, input.parentIds);
        await tx.structureUnitLink.deleteMany({ where: { childId: unit.id } });
        await tx.structureUnitLink.createMany({ data: parents.map((p) => ({ schoolId, parentId: p.id, childId: unit.id })) });
        parentNames = parents.map((p) => p.name);
      }

      const next = {
        name,
        code: input.code === undefined ? unit.code : input.code,
        sortOrder: input.sortOrder ?? unit.sortOrder,
        status: input.status ?? unit.status,
      };
      const diff: Record<string, unknown> = changesOf(unit as unknown as Record<string, unknown>, next);
      if (parentNames) diff.parents = { from: unit.parentLinks.map((l) => l.parent.name), to: parentNames };
      if (Object.keys(diff).length === 0) return unit;

      const saved = await tx.structureUnit.update({ where: { id: unit.id }, data: { ...next, nameKey: nameKeyOf(name) } });
      const action = next.status !== unit.status ? (next.status === 'ARCHIVED' ? 'unit_archived' : 'unit_restored') : 'unit_updated';
      await this.record(tx, schoolId, actorUserId, action, unit.id, name, { kind: unit.kind.name, changes: diff as Prisma.InputJsonObject });
      return saved;
    });
  }

  /** Only a unit nothing refers to; otherwise archive it to keep the history. */
  removeUnit(schoolId: string, actorUserId: string, unitId: string) {
    return this.config.write(schoolId, async (tx) => {
      const unit = await tx.structureUnit.findFirst({
        where: { id: unitId, schoolId },
        include: { kind: true, academicYear: true, _count: { select: { childLinks: true, offerings: true, teaching: true, enrollments: true, feeConfigurationUnits: true, feeAssignments: true, attendanceRegisters: true, examinationUnits: true, examScores: true, examResults: true } } },
      });
      if (!unit) throw notFound('Unit');
      this.assertNotHistory(unit.academicYear);
      if (unit._count.enrollments > 0) {
        throw conflict('UNIT_IN_USE', `${unit.name} has student enrolments, which are kept as history. Archive it instead.`);
      }
      if (unit._count.feeConfigurationUnits > 0 || unit._count.feeAssignments > 0) {
        throw conflict('UNIT_IN_USE', `${unit.name} is part of a fee configuration or has fees assigned, which are kept as history. Archive it instead.`);
      }
      if (unit._count.attendanceRegisters > 0) {
        throw conflict('UNIT_IN_USE', `${unit.name} has attendance registers, which are kept as history. Archive it instead.`);
      }
      if (unit._count.examinationUnits > 0 || unit._count.examScores > 0 || unit._count.examResults > 0) {
        throw conflict('UNIT_IN_USE', `${unit.name} is part of an examination or has scores or results, which are kept as history. Archive it instead.`);
      }
      if (unit._count.teaching > 0) {
        throw conflict('UNIT_IN_USE', `${unit.name} has teaching assignments, which are kept as history. Archive it instead.`);
      }
      if (unit._count.childLinks > 0 || unit._count.offerings > 0) {
        throw conflict('UNIT_IN_USE', `${unit.name} has ${unit._count.childLinks} unit(s) under it and ${unit._count.offerings} subject offering(s). Archive it instead to keep the history.`);
      }
      await tx.structureUnit.delete({ where: { id: unit.id } });
      await this.record(tx, schoolId, actorUserId, 'unit_deleted', unit.id, unit.name, { kind: unit.kind.name });
      return { deleted: true };
    });
  }

  // --- Rules --------------------------------------------------------------

  private assertNotHistory(year: { name: string; status: string } | null) {
    if (year && (FROZEN_YEAR_STATUSES as readonly string[]).includes(year.status)) {
      throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is ${year.status.toLowerCase()}, so its structure is kept as it was`);
    }
  }

  private async assertNameFree(tx: Prisma.TransactionClient, schoolId: string, kindId: string, yearId: string | null, name: string, exceptId?: string) {
    const clash = await tx.structureUnit.findFirst({
      where: { schoolId, kindId, academicYearId: yearId, nameKey: nameKeyOf(name), ...(exceptId && { id: { not: exceptId } }) },
    });
    if (clash) throw conflict('STRUCTURE_NAME_TAKEN', `"${clash.name}" already exists${yearId ? ' for this year' : ''}`);
  }

  /** The units a unit may sit under: active, of a lower tier, and persistent or of the same year. */
  private async parentsFor(
    tx: Prisma.TransactionClient,
    schoolId: string,
    kind: { id: string; rank: number; name: string },
    yearId: string | null,
    parentIds: string[],
  ) {
    const ids = [...new Set(parentIds)];
    if (ids.length === 0) return [];
    const parents = await tx.structureUnit.findMany({ where: { schoolId, id: { in: ids } }, include: { kind: true } });
    if (parents.length !== ids.length) throw invalid('parentIds', 'One of the chosen parents does not exist');
    for (const parent of parents) {
      if (parent.status !== 'ACTIVE') throw invalid('parentIds', `${parent.name} is archived`);
      if (parent.kind.rank >= kind.rank) {
        throw invalid('parentIds', `${parent.name} (${parent.kind.name}) is not above ${kind.name} in the structure`);
      }
      if (parent.academicYearId && parent.academicYearId !== yearId) {
        throw invalid('parentIds', `${parent.name} belongs to a different academic year`);
      }
    }
    return parents;
  }

  private async assertRanksStillOrdered(tx: Prisma.TransactionClient, schoolId: string, kindId: string, rank: number) {
    const broken = await tx.structureUnitLink.findFirst({
      where: {
        schoolId,
        OR: [
          { parent: { kindId }, child: { kind: { rank: { lte: rank } } } },
          { child: { kindId }, parent: { kind: { rank: { gte: rank } } } },
        ],
      },
      include: { parent: { select: { name: true } }, child: { select: { name: true } } },
    });
    if (broken) {
      throw conflict('RANK_CONFLICT', `That order would put ${broken.child.name} above ${broken.parent.name}, which it sits under`);
    }
  }

  private record(tx: Prisma.TransactionClient, schoolId: string, actorUserId: string, action: string, id: string, name: string, extra: Record<string, unknown>) {
    return this.config.record(tx, 'STRUCTURE_CHANGED', schoolId, actorUserId, { action, id, name, ...(extra as Record<string, Prisma.InputJsonValue | null>) });
  }
}
