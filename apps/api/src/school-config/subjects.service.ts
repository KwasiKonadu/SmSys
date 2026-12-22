import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { OfferingRequirement, SubjectStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import { assertFresh, changesOf, conflict, FROZEN_YEAR_STATUSES, invalid, notFound, SchoolConfigService } from './config-support.js';

interface SubjectInput {
  name: string;
  code?: string | null;
  description?: string | null;
  categoryId?: string | null;
  status?: SubjectStatus;
}

const codeKeyOf = (code: string | null | undefined) => (code ? code.toUpperCase().replace(/[^A-Z0-9]/g, '') : null);

/**
 * Subjects, their categories, and where each is offered. An offering links a
 * subject to a unit of the structure (a level, grade or class), so a subject
 * is taught only where the school says it is. Teacher assignments and student
 * subject enrolment will refer to offerings.
 */
@Injectable()
export class SubjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SchoolConfigService,
  ) {}

  async list(schoolId: string, filter: { status?: SubjectStatus; unitId?: string }) {
    const [categories, subjects] = await Promise.all([
      this.prisma.subjectCategory.findMany({ where: { schoolId }, orderBy: { name: 'asc' }, include: { _count: { select: { subjects: true } } } }),
      this.prisma.subject.findMany({
        where: {
          schoolId,
          ...(filter.status && { status: filter.status }),
          ...(filter.unitId && { offerings: { some: { unitId: filter.unitId } } }),
        },
        orderBy: { name: 'asc' },
        include: {
          offerings: {
            orderBy: { createdAt: 'asc' },
            select: { id: true, unitId: true, requirement: true, unit: { select: { name: true, kind: { select: { name: true } }, academicYear: { select: { name: true, status: true } } } } },
          },
        },
      }),
    ]);
    return {
      categories: categories.map((c) => ({ id: c.id, name: c.name, subjectCount: c._count.subjects, updatedAt: c.updatedAt })),
      subjects: subjects.map((s) => ({
        id: s.id,
        name: s.name,
        code: s.code,
        description: s.description,
        categoryId: s.categoryId,
        status: s.status,
        updatedAt: s.updatedAt,
        offerings: s.offerings.map((o) => ({
          id: o.id,
          unitId: o.unitId,
          requirement: o.requirement,
          unitName: o.unit.name,
          kindName: o.unit.kind.name,
          academicYear: o.unit.academicYear?.name ?? null,
          locked: o.unit.academicYear ? (FROZEN_YEAR_STATUSES as readonly string[]).includes(o.unit.academicYear.status) : false,
        })),
      })),
    };
  }

  // --- Categories ---------------------------------------------------------

  createCategory(schoolId: string, actorUserId: string, input: { name: string }) {
    return this.config.write(schoolId, async (tx) => {
      if (await tx.subjectCategory.findFirst({ where: { schoolId, nameKey: nameKeyOf(input.name) } })) {
        throw conflict('SUBJECT_NAME_TAKEN', `A category called "${input.name}" already exists`);
      }
      const category = await tx.subjectCategory.create({ data: { schoolId, name: input.name, nameKey: nameKeyOf(input.name) } });
      await this.record(tx, schoolId, actorUserId, 'category_created', category.id, category.name, {});
      return category;
    });
  }

  renameCategory(schoolId: string, actorUserId: string, categoryId: string, input: { name: string }) {
    return this.config.write(schoolId, async (tx) => {
      const category = await tx.subjectCategory.findFirst({ where: { id: categoryId, schoolId } });
      if (!category) throw notFound('Category');
      if (await tx.subjectCategory.findFirst({ where: { schoolId, nameKey: nameKeyOf(input.name), id: { not: category.id } } })) {
        throw conflict('SUBJECT_NAME_TAKEN', `A category called "${input.name}" already exists`);
      }
      if (input.name === category.name) return category;
      const saved = await tx.subjectCategory.update({ where: { id: category.id }, data: { name: input.name, nameKey: nameKeyOf(input.name) } });
      await this.record(tx, schoolId, actorUserId, 'category_updated', category.id, saved.name, { changes: { name: { from: category.name, to: saved.name } } });
      return saved;
    });
  }

  removeCategory(schoolId: string, actorUserId: string, categoryId: string) {
    return this.config.write(schoolId, async (tx) => {
      const category = await tx.subjectCategory.findFirst({ where: { id: categoryId, schoolId } });
      if (!category) throw notFound('Category');
      const subjects = await tx.subject.count({ where: { categoryId } });
      if (subjects > 0) throw conflict('CATEGORY_IN_USE', `${subjects} subject(s) are in this category. Move them first.`);
      await tx.subjectCategory.delete({ where: { id: category.id } });
      await this.record(tx, schoolId, actorUserId, 'category_deleted', category.id, category.name, {});
      return { deleted: true };
    });
  }

  // --- Subjects -----------------------------------------------------------

  createSubject(schoolId: string, actorUserId: string, input: SubjectInput) {
    return this.config.write(schoolId, async (tx) => {
      await this.assertUnique(tx, schoolId, input.name, input.code);
      await this.assertCategory(tx, schoolId, input.categoryId);
      const subject = await tx.subject.create({
        data: {
          schoolId,
          name: input.name,
          nameKey: nameKeyOf(input.name),
          code: input.code ?? null,
          codeKey: codeKeyOf(input.code),
          description: input.description ?? null,
          categoryId: input.categoryId ?? null,
          status: input.status ?? 'ACTIVE',
        },
      });
      await this.record(tx, schoolId, actorUserId, 'subject_created', subject.id, subject.name, { code: subject.code });
      return subject;
    });
  }

  updateSubject(schoolId: string, actorUserId: string, subjectId: string, input: Partial<SubjectInput> & { expectedUpdatedAt?: string }) {
    return this.config.write(schoolId, async (tx) => {
      const subject = await tx.subject.findFirst({ where: { id: subjectId, schoolId } });
      if (!subject) throw notFound('Subject');
      assertFresh(subject.updatedAt, input.expectedUpdatedAt);

      const next = {
        name: input.name ?? subject.name,
        code: input.code === undefined ? subject.code : input.code,
        description: input.description === undefined ? subject.description : input.description,
        categoryId: input.categoryId === undefined ? subject.categoryId : input.categoryId,
        status: input.status ?? subject.status,
      };
      await this.assertUnique(tx, schoolId, next.name, next.code, subject.id);
      if (next.categoryId !== subject.categoryId) await this.assertCategory(tx, schoolId, next.categoryId);

      const diff = changesOf(subject as unknown as Record<string, unknown>, next);
      if (Object.keys(diff).length === 0) return subject;
      const saved = await tx.subject.update({
        where: { id: subject.id },
        data: { ...next, nameKey: nameKeyOf(next.name), codeKey: codeKeyOf(next.code) },
      });
      const action = next.status !== subject.status ? (next.status === 'INACTIVE' ? 'subject_deactivated' : 'subject_activated') : 'subject_updated';
      await this.record(tx, schoolId, actorUserId, action, subject.id, saved.name, { changes: diff });
      return saved;
    });
  }

  /** Only a subject taught nowhere; otherwise make it inactive to keep the history. */
  removeSubject(schoolId: string, actorUserId: string, subjectId: string) {
    return this.config.write(schoolId, async (tx) => {
      const subject = await tx.subject.findFirst({ where: { id: subjectId, schoolId } });
      if (!subject) throw notFound('Subject');
      const offerings = await tx.subjectOffering.count({ where: { subjectId } });
      if (offerings > 0) throw conflict('SUBJECT_IN_USE', `${subject.name} is offered in ${offerings} place(s). Make it inactive instead to keep the history.`);
      const exams = (await tx.examinationSubject.count({ where: { subjectId } })) + (await tx.examScore.count({ where: { subjectId } })) + (await tx.examResult.count({ where: { subjectId } }));
      if (exams > 0) throw conflict('SUBJECT_IN_USE', `${subject.name} is part of examinations or has scores or results, which are kept as history. Make it inactive instead.`);
      await tx.subject.delete({ where: { id: subject.id } });
      await this.record(tx, schoolId, actorUserId, 'subject_deleted', subject.id, subject.name, {});
      return { deleted: true };
    });
  }

  // --- Offerings ----------------------------------------------------------

  /** Offers a subject at each of the units. Units that already offer it are left as they are. */
  addOfferings(schoolId: string, actorUserId: string, subjectId: string, input: { unitIds: string[]; requirement: OfferingRequirement }) {
    return this.config.write(schoolId, async (tx) => {
      const subject = await tx.subject.findFirst({ where: { id: subjectId, schoolId } });
      if (!subject) throw notFound('Subject');
      if (subject.status !== 'ACTIVE') throw conflict('SUBJECT_INACTIVE', `${subject.name} is inactive. Make it active before offering it.`);

      const ids = [...new Set(input.unitIds)];
      const units = await tx.structureUnit.findMany({ where: { schoolId, id: { in: ids } }, include: { academicYear: true } });
      if (units.length !== ids.length) throw invalid('unitIds', 'One of the chosen places does not exist');
      for (const unit of units) {
        if (unit.status !== 'ACTIVE') throw invalid('unitIds', `${unit.name} is archived`);
        if (unit.academicYear && (FROZEN_YEAR_STATUSES as readonly string[]).includes(unit.academicYear.status)) {
          throw conflict('ACADEMIC_YEAR_LOCKED', `${unit.name} belongs to ${unit.academicYear.name}, which is kept as it was`);
        }
      }

      const existing = new Set((await tx.subjectOffering.findMany({ where: { subjectId, unitId: { in: ids } }, select: { unitId: true } })).map((o) => o.unitId));
      const added = units.filter((u) => !existing.has(u.id));
      await tx.subjectOffering.createMany({
        data: added.map((u) => ({ schoolId, subjectId, unitId: u.id, requirement: input.requirement })),
      });
      if (added.length > 0) {
        await this.record(tx, schoolId, actorUserId, 'offering_added', subject.id, subject.name, {
          units: added.map((u) => u.name),
          requirement: input.requirement,
        });
      }
      const offerings = await tx.subjectOffering.findMany({ where: { schoolId, subjectId, unitId: { in: ids } }, select: { id: true, unitId: true } });
      return { added: added.length, alreadyOffered: existing.size, offerings };
    });
  }

  updateOffering(schoolId: string, actorUserId: string, offeringId: string, requirement: OfferingRequirement) {
    return this.config.write(schoolId, async (tx) => {
      const offering = await this.offering(tx, schoolId, offeringId);
      if (offering.requirement === requirement) return offering;
      const saved = await tx.subjectOffering.update({ where: { id: offering.id }, data: { requirement } });
      await this.record(tx, schoolId, actorUserId, 'offering_updated', offering.subjectId, offering.subject.name, {
        unit: offering.unit.name,
        changes: { requirement: { from: offering.requirement, to: requirement } },
      });
      return saved;
    });
  }

  removeOffering(schoolId: string, actorUserId: string, offeringId: string) {
    return this.config.write(schoolId, async (tx) => {
      const offering = await this.offering(tx, schoolId, offeringId);
      const teaching = await tx.teachingAssignment.count({ where: { offeringId: offering.id } });
      if (teaching > 0) {
        throw conflict('OFFERING_IN_USE', `${teaching} teaching assignment(s) refer to this offering. They are kept as history, so it cannot be removed.`);
      }
      await tx.subjectOffering.delete({ where: { id: offering.id } });
      await this.record(tx, schoolId, actorUserId, 'offering_removed', offering.subjectId, offering.subject.name, { unit: offering.unit.name });
      return { deleted: true };
    });
  }

  private async offering(tx: Prisma.TransactionClient, schoolId: string, offeringId: string) {
    const offering = await tx.subjectOffering.findFirst({
      where: { id: offeringId, schoolId },
      include: { subject: true, unit: { include: { academicYear: true } } },
    });
    if (!offering) throw notFound('Offering');
    if (offering.unit.academicYear && (FROZEN_YEAR_STATUSES as readonly string[]).includes(offering.unit.academicYear.status)) {
      throw conflict('ACADEMIC_YEAR_LOCKED', `${offering.unit.academicYear.name} is kept as it was`);
    }
    return offering;
  }

  private async assertUnique(tx: Prisma.TransactionClient, schoolId: string, name: string, code: string | null | undefined, exceptId?: string) {
    const not = exceptId ? { id: { not: exceptId } } : {};
    if (await tx.subject.findFirst({ where: { schoolId, nameKey: nameKeyOf(name), ...not } })) {
      throw conflict('SUBJECT_NAME_TAKEN', `A subject called "${name}" already exists`);
    }
    const key = codeKeyOf(code);
    if (key && (await tx.subject.findFirst({ where: { schoolId, codeKey: key, ...not } }))) {
      throw conflict('SUBJECT_CODE_TAKEN', `The code "${code}" is already used by another subject`);
    }
  }

  private async assertCategory(tx: Prisma.TransactionClient, schoolId: string, categoryId?: string | null) {
    if (categoryId && !(await tx.subjectCategory.findFirst({ where: { id: categoryId, schoolId }, select: { id: true } }))) {
      throw invalid('categoryId', 'Choose one of the school\'s categories');
    }
  }

  private record(tx: Prisma.TransactionClient, schoolId: string, actorUserId: string, action: string, id: string, name: string, extra: Record<string, unknown>) {
    return this.config.record(tx, 'SUBJECT_CHANGED', schoolId, actorUserId, { action, id, name, ...(extra as Record<string, Prisma.InputJsonValue | null>) });
  }
}
