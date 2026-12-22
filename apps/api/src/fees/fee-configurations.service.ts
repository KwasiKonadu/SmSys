import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import { assertFresh, conflict, FROZEN_YEAR_STATUSES, invalid, notFound } from '../school-config/config-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import type { ConfigurationInput, ConfigurationUpdate } from './fee-schemas.js';
import { DEFAULT_PAYMENT_METHODS, FeeSupport, fmt, Money } from './fee-support.js';
import { applyFees, FEE_CHANGED, releaseFees } from './auto-fees.js';

const include = {
  year: { select: { id: true, name: true, status: true } },
  units: { select: { unit: { select: { id: true, name: true, sortOrder: true, kind: { select: { name: true } } } } } },
  _count: { select: { assignments: { where: { supersededAt: null } } } },
} satisfies Prisma.FeeConfigurationInclude;

type Row = Prisma.FeeConfigurationGetPayload<{ include: typeof include }>;

export const presentConfiguration = (c: Row) => ({
  id: c.id,
  name: c.name,
  description: c.description,
  amount: fmt(c.amount),
  currency: c.currency,
  status: c.status,
  academicYear: c.year,
  units: c.units.map((u) => ({ id: u.unit.id, name: u.unit.name, kind: u.unit.kind?.name ?? null, sortOrder: u.unit.sortOrder })).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
  assignmentCount: c._count.assignments,
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
});

@Injectable()
export class FeeConfigurationsService {
  constructor(private readonly s: FeeSupport) {}

  async list(schoolId: string, query: { academicYearId?: string; status?: 'ACTIVE' | 'INACTIVE' }) {
    const rows = await this.s.prisma.feeConfiguration.findMany({
      where: { schoolId, academicYearId: query.academicYearId, status: query.status },
      include,
      orderBy: [{ year: { startDate: 'desc' } }, { name: 'asc' }],
    });
    return { items: rows.map(presentConfiguration) };
  }

  async get(schoolId: string, id: string) {
    const row = await this.s.prisma.feeConfiguration.findFirst({ where: { id, schoolId }, include });
    if (!row) throw notFound('Fee configuration');
    return presentConfiguration(row);
  }

  /** The year must be the school's and open; each class must be the school's, active, and valid in that year. */
  private async checkPlacement(tx: Prisma.TransactionClient, schoolId: string, yearId: string, unitIds: string[]) {
    const year = await tx.academicYear.findFirst({ where: { id: yearId, schoolId } });
    if (!year) throw invalid('academicYearId', 'Choose an academic year of this school');
    if ((FROZEN_YEAR_STATUSES as readonly string[]).includes(year.status)) throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is ${year.status.toLowerCase()}; its fees can no longer be configured`);
    const ids = [...new Set(unitIds)];
    const units = await tx.structureUnit.findMany({ where: { schoolId, id: { in: ids } } });
    if (units.length !== ids.length) throw invalid('unitIds', 'Choose classes of this school');
    for (const unit of units) {
      if (unit.academicYearId && unit.academicYearId !== yearId) throw invalid('unitIds', `${unit.name} belongs to another academic year`);
      if (unit.status !== 'ACTIVE') throw invalid('unitIds', `${unit.name} is archived`);
    }
    return { year, ids };
  }

  /** A class is in at most one active fee group per year; say which when it is not. */
  private async checkConflicts(tx: Prisma.TransactionClient, schoolId: string, yearId: string, unitIds: string[], exceptConfigurationId?: string) {
    const clashes = await tx.feeConfigurationUnit.findMany({
      where: { schoolId, academicYearId: yearId, status: 'ACTIVE', unitId: { in: unitIds }, feeConfigurationId: exceptConfigurationId ? { not: exceptConfigurationId } : undefined },
      select: { unit: { select: { name: true } }, configuration: { select: { name: true } } },
    });
    if (clashes.length) {
      throw conflict('FEE_UNIT_CONFLICT', 'A class can belong to only one active fee group in a year', {
        conflicts: clashes.map((c) => ({ unit: c.unit.name, configuration: c.configuration.name })),
      });
    }
  }

  async insert(tx: Prisma.TransactionClient, schoolId: string, actorUserId: string, input: ConfigurationInput) {
    const { year, ids } = await this.checkPlacement(tx, schoolId, input.academicYearId, input.unitIds);
    const nameKey = nameKeyOf(input.name);
    if (await tx.feeConfiguration.findFirst({ where: { schoolId, academicYearId: year.id, nameKey }, select: { id: true } })) {
      throw conflict('FEE_CONFIGURATION_EXISTS', `${year.name} already has a fee called "${input.name}"`);
    }
    await this.checkConflicts(tx, schoolId, year.id, ids);
    const currency = await this.s.currencyOf(tx, schoolId);
    const row = await tx.feeConfiguration.create({
      data: { schoolId, academicYearId: year.id, name: input.name, nameKey, description: input.description ?? null, amount: new Money(input.amount), currency, createdByUserId: actorUserId },
    });
    await tx.feeConfigurationUnit.createMany({ data: ids.map((unitId) => ({ schoolId, feeConfigurationId: row.id, academicYearId: year.id, status: 'ACTIVE' as const, unitId })) });
    await this.s.record(tx, 'FEE_CONFIGURATION_CHANGED', schoolId, actorUserId, {
      action: 'created', configurationId: row.id, name: row.name, academicYear: year.name, amount: fmt(row.amount), currency, classes: ids.length,
    });
    return row.id;
  }

  async create(schoolId: string, actorUserId: string, input: ConfigurationInput) {
    try {
      const id = await this.s.write(schoolId, async (tx) => {
        const created = await this.insert(tx, schoolId, actorUserId, input);
        await applyFees(tx, this.s.config, schoolId, actorUserId);
        return created;
      });
      return await this.get(schoolId, id);
    } catch (error) {
      throw uniqueViolation(error, 'FEE_CONFIGURATION_EXISTS', 'That fee name or class is already in use for the year');
    }
  }

  async update(schoolId: string, id: string, actorUserId: string, input: ConfigurationUpdate) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const current = await tx.feeConfiguration.findFirst({ where: { id, schoolId }, include: { year: true, units: true } });
        if (!current) throw notFound('Fee configuration');
        assertFresh(current.updatedAt, input.expectedUpdatedAt);
        const frozen = (FROZEN_YEAR_STATUSES as readonly string[]).includes(current.year.status);
        const newAmount = input.amount === undefined ? undefined : new Money(input.amount);
        const currentUnits = current.units.map((u) => u.unitId).sort();
        const newUnits = input.unitIds ? [...new Set(input.unitIds)].sort() : undefined;
        const amountChanges = newAmount !== undefined && !newAmount.eq(current.amount);
        const unitsChange = newUnits !== undefined && (newUnits.length !== currentUnits.length || newUnits.some((u, i) => u !== currentUnits[i]));
        if (amountChanges || unitsChange) {
          if (frozen) throw conflict('ACADEMIC_YEAR_LOCKED', `${current.year.name} is ${current.year.status.toLowerCase()}; its fees can no longer be changed`);
        }
        const willBe = input.status ?? current.status;
        const finalUnits = newUnits ?? currentUnits;
        if (unitsChange) await this.checkPlacement(tx, schoolId, current.academicYearId, finalUnits);
        if (willBe === 'ACTIVE' && (unitsChange || current.status === 'INACTIVE')) {
          if (frozen) throw conflict('ACADEMIC_YEAR_LOCKED', `${current.year.name} is ${current.year.status.toLowerCase()}; its fees cannot be reactivated`);
          await this.checkConflicts(tx, schoolId, current.academicYearId, finalUnits, current.id);
        }
        const nameKey = input.name ? nameKeyOf(input.name) : current.nameKey;
        if (nameKey !== current.nameKey && (await tx.feeConfiguration.findFirst({ where: { schoolId, academicYearId: current.academicYearId, nameKey, id: { not: id } }, select: { id: true } }))) {
          throw conflict('FEE_CONFIGURATION_EXISTS', `${current.year.name} already has a fee called "${input.name}"`);
        }
        // The class rows follow the configuration's status through a composite key, so they change with it.
        const saved = await tx.feeConfiguration.update({
          where: { id },
          data: {
            name: input.name ?? undefined, nameKey, description: input.description === undefined ? undefined : input.description,
            amount: amountChanges ? newAmount : undefined, status: willBe,
          },
        });
        if (unitsChange) {
          await tx.feeConfigurationUnit.deleteMany({ where: { feeConfigurationId: id } });
          await tx.feeConfigurationUnit.createMany({ data: finalUnits.map((unitId) => ({ schoolId, feeConfigurationId: id, academicYearId: current.academicYearId, status: saved.status, unitId })) });
        }
        const changed = [input.name && input.name !== current.name && 'name', input.description !== undefined && input.description !== current.description && 'description', amountChanges && 'amount', unitsChange && 'classes', willBe !== current.status && 'status'].filter(Boolean) as string[];
        await this.s.record(tx, 'FEE_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: willBe !== current.status && changed.length === 1 ? (willBe === 'ACTIVE' ? 'activated' : 'deactivated') : 'updated',
          configurationId: id, name: saved.name, academicYear: current.year.name, changed,
          ...(amountChanges ? { amountBefore: fmt(current.amount), amountAfter: fmt(saved.amount) } : {}),
        });
        // Students with nothing paid yet get the fee as it now is; money already paid keeps the fee it was paid against.
        if (amountChanges || unitsChange) {
          await releaseFees(tx, this.s.config, schoolId, actorUserId, { feeConfigurationId: id, ...(!amountChanges && { unitId: { notIn: finalUnits } }) }, FEE_CHANGED);
        }
        await applyFees(tx, this.s.config, schoolId, actorUserId);
      });
      return await this.get(schoolId, id);
    } catch (error) {
      throw uniqueViolation(error, 'FEE_UNIT_CONFLICT', 'A class can belong to only one active fee group in a year');
    }
  }

  // --- Payment methods: the school's own list, with defaults ---

  async methods(schoolId: string) {
    if ((await this.s.prisma.feePaymentMethod.count({ where: { schoolId } })) === 0) {
      await this.s.write(schoolId, (tx) =>
        tx.feePaymentMethod.createMany({
          data: DEFAULT_PAYMENT_METHODS.map((name, i) => ({ schoolId, name, nameKey: nameKeyOf(name), sortOrder: i + 1 })),
          skipDuplicates: true,
        }),
      );
    }
    const rows = await this.s.prisma.feePaymentMethod.findMany({ where: { schoolId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
    return { items: rows.map((m) => ({ id: m.id, name: m.name, status: m.status, sortOrder: m.sortOrder })) };
  }

  async createMethod(schoolId: string, actorUserId: string, input: { name: string; sortOrder?: number }) {
    await this.methods(schoolId);
    try {
      await this.s.write(schoolId, async (tx) => {
        const nameKey = nameKeyOf(input.name);
        if (await tx.feePaymentMethod.findFirst({ where: { schoolId, nameKey }, select: { id: true } })) throw conflict('PAYMENT_METHOD_EXISTS', `"${input.name}" already exists`);
        const row = await tx.feePaymentMethod.create({ data: { schoolId, name: input.name, nameKey, sortOrder: input.sortOrder ?? 100 } });
        await this.s.record(tx, 'FEE_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'method_created', methodId: row.id, name: row.name });
      });
    } catch (error) {
      throw uniqueViolation(error, 'PAYMENT_METHOD_EXISTS', `"${input.name}" already exists`);
    }
    return this.methods(schoolId);
  }

  async updateMethod(schoolId: string, id: string, actorUserId: string, input: { name?: string; sortOrder?: number; status?: 'ACTIVE' | 'INACTIVE' }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const current = await tx.feePaymentMethod.findFirst({ where: { id, schoolId } });
        if (!current) throw notFound('Payment method');
        const nameKey = input.name ? nameKeyOf(input.name) : current.nameKey;
        if (nameKey !== current.nameKey && (await tx.feePaymentMethod.findFirst({ where: { schoolId, nameKey, id: { not: id } }, select: { id: true } }))) {
          throw conflict('PAYMENT_METHOD_EXISTS', `"${input.name}" already exists`);
        }
        const saved = await tx.feePaymentMethod.update({ where: { id }, data: { name: input.name, nameKey, sortOrder: input.sortOrder, status: input.status } });
        await this.s.record(tx, 'FEE_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: 'method_updated', methodId: id, name: saved.name, changed: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined),
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'PAYMENT_METHOD_EXISTS', 'That name already exists');
    }
    return this.methods(schoolId);
  }
}
