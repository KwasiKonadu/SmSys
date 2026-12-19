import { Injectable } from '@nestjs/common';
import { FeePermissions as P } from '../../../access/permissions/fees.permissions.js';
import { FeeConfigurationsService } from '../../../fees/fee-configurations.service.js';
import { FeePaymentsService } from '../../../fees/fee-payments.service.js';
import { configurationSchema, paymentSchema } from '../../../fees/fee-schemas.js';
import { FeeSupport, fmt, Money, totalsFor } from '../../../fees/fee-support.js';
import { identifierKeyOf, nameKeyOf } from '../../../registrations/registration-catalogue.js';
import { check, conflict, invalid, skip, type Adapter, type Context, type Plan } from '../adapter.js';
import type { Field, Values } from '../fields.js';
import { day, enrolmentIn, findStudent, findUnit, findYear, isoOf, label } from './lookup.js';

const admission: Field = { key: 'admissionNumber', label: 'Admission number', type: 'text', required: true, aliases: ['Admission no', 'Adm No', 'Student number', 'Student ID'] };
const year: Field = { key: 'academicYear', label: 'Academic year', type: 'text', required: true, aliases: ['Year', 'Session year'] };
const unit: Field = { key: 'unit', label: 'Class', type: 'text', aliases: ['Form', 'Grade', 'Level'] };
const amount: Field = { key: 'amount', label: 'Amount', type: 'money', required: true, aliases: ['Fee amount', 'Amount paid'] };
const currency: Field = { key: 'currency', label: 'Currency', type: 'text' };

const CONFIGURATION_FIELDS: Field[] = [
  { key: 'name', label: 'Fee name', type: 'text', required: true, aliases: ['Fee', 'Name'] },
  year, amount, currency,
  { key: 'classes', label: 'Classes', type: 'list', required: true, aliases: ['Class'] },
  { key: 'description', label: 'Description', type: 'text' },
];
const ASSIGNMENT_FIELDS: Field[] = [
  admission, year, unit,
  { key: 'description', label: 'Fee name', type: 'text', required: true, aliases: ['Fee', 'Description'] },
  amount, currency,
  { key: 'assignedOn', label: 'Date charged', type: 'date', required: true, aliases: ['Assigned on', 'Date'] },
];
const PAYMENT_FIELDS: Field[] = [
  admission, year, unit, amount, currency,
  { key: 'paidOn', label: 'Payment date', type: 'date', required: true, aliases: ['Date paid', 'Date'] },
  { key: 'method', label: 'Payment method', type: 'text', required: true, mappable: true, aliases: ['Method', 'Mode of payment'] },
  { key: 'reference', label: 'Payment reference', type: 'text', required: true, aliases: ['Reference', 'Transaction ID'] },
  { key: 'payerName', label: 'Paid by', type: 'text', aliases: ['Payer'] },
  { key: 'receiptNumber', label: 'Original receipt number', type: 'text', aliases: ['Receipt number', 'Receipt no'] },
  { key: 'notes', label: 'Notes', type: 'text' },
];

/** Financial history. Only what the fee model can say truthfully is accepted; nothing is converted or invented. */
@Injectable()
export class FinanceAdapters {
  constructor(
    private readonly fees: FeeSupport,
    private readonly configurations: FeeConfigurationsService,
    private readonly payments: FeePaymentsService,
  ) {}

  list(): Adapter[] {
    return [
      { type: 'FEE_CONFIGURATIONS', label: 'Fee configurations', schemaVersion: 1, fields: CONFIGURATION_FIELDS, modes: ['CREATE_ONLY'], permissions: [P.CONFIGURATIONS_MANAGE], plan: (c, v) => this.configuration(c, v) },
      { type: 'FEE_ASSIGNMENTS', label: 'Fees charged to students', schemaVersion: 1, fields: ASSIGNMENT_FIELDS, modes: ['CREATE_ONLY'], permissions: [P.ASSIGNMENTS_MANAGE], plan: (c, v) => this.assignment(c, v) },
      { type: 'FEE_PAYMENTS', label: 'Fee payments', schemaVersion: 1, fields: PAYMENT_FIELDS, modes: ['HISTORICAL'], permissions: [P.PAYMENTS_RECORD], plan: (c, v) => this.payment(c, v) },
    ];
  }

  private async wrongCurrency(c: Context, values: Values) {
    const given = values.currency as string | undefined;
    return given && given.toUpperCase() !== c.currency ? invalid(`The school keeps its fees in ${c.currency}; ${given} amounts are not converted`) : null;
  }

  private async configuration(c: Context, values: Values): Promise<Plan> {
    const refused = await this.wrongCurrency(c, values);
    if (refused) return refused;
    const schoolId = c.school.schoolId;
    const found = await findYear(c, String(values.academicYear));
    if (!found) return invalid(`There is no academic year called "${values.academicYear as string}"`);
    const unitIds: string[] = [];
    for (const name of values.classes as string[]) {
      const match = await findUnit(c, found.id, name);
      if (!match.unit) return invalid(match.problem!);
      unitIds.push(match.unit.id);
    }
    const input = check(configurationSchema, { academicYearId: found.id, name: values.name, amount: values.amount, unitIds, description: values.description }, CONFIGURATION_FIELDS);
    if ('plan' in input) return input.plan;
    const key = `${found.id}:${nameKeyOf(input.data.name)}`;
    const existing = await c.tx.feeConfiguration.findFirst({ where: { schoolId, academicYearId: found.id, nameKey: nameKeyOf(input.data.name) }, include: { units: true } });
    if (existing) {
      const same = existing.amount.eq(input.data.amount) && existing.units.map((u) => u.unitId).sort().join() === [...new Set(unitIds)].sort().join();
      return same ? skip(key, `The fee "${existing.name}" is already configured`) : conflict(`${found.name} already has a fee called "${existing.name}" with a different amount or classes`, key);
    }
    const taken = await c.tx.feeConfigurationUnit.findFirst({ where: { schoolId, academicYearId: found.id, unitId: { in: unitIds }, status: 'ACTIVE' } });
    if (taken) return conflict('One of those classes already has an active fee in that year', key);
    return { outcome: 'CREATE', keys: [key, ...unitIds.map((id) => `${found.id}:unit:${id}`)], apply: () => this.configurations.insert(c.tx, schoolId, c.school.userId, input.data) };
  }

  private async assignment(c: Context, values: Values): Promise<Plan> {
    const refused = await this.wrongCurrency(c, values);
    if (refused) return refused;
    const schoolId = c.school.schoolId;
    const student = await findStudent(c, values.admissionNumber);
    if (!student) return invalid(`No student has the admission number ${values.admissionNumber as string}`);
    const found = await findYear(c, String(values.academicYear));
    if (!found) return invalid(`There is no academic year called "${values.academicYear as string}"`);
    if (found.status === 'ARCHIVED') return invalid(`${found.name} is archived; fees can no longer be added to it`);
    const match = await enrolmentIn(c, student.id, found.id, values.unit as string | undefined);
    if (!match.enrollment) return invalid(match.problem!);
    const enrolment = match.enrollment;
    const description = String(values.description).trim();
    if (description.length > 120) return invalid('Fee name may have at most 120 characters');
    const charged = new Money(values.amount as string);
    if (!charged.gt(0)) return invalid('The amount must be greater than zero');
    const assignedOn = values.assignedOn as string;
    if (assignedOn > c.today) return invalid('Date charged cannot be in the future');

    const key = enrolment.id;
    const current = await c.tx.feeAssignment.findFirst({ where: { schoolId, enrollmentId: enrolment.id, supersededAt: null } });
    if (current) {
      const same = current.amount.eq(charged) && nameKeyOf(current.description) === nameKeyOf(description);
      return same ? skip(key, `${label(student)} has already been charged this fee`) : conflict(`${label(student)} already has a different fee for that year; correct it on the student's page`, key);
    }
    // Linked to a configured fee only when it is visibly the same one.
    const configuration = await c.tx.feeConfiguration.findFirst({ where: { schoolId, academicYearId: found.id, nameKey: nameKeyOf(description) } });
    return {
      outcome: 'CREATE', keys: [key],
      apply: async () => {
        const row = await c.tx.feeAssignment.create({
          data: {
            schoolId, studentId: student.id, enrollmentId: enrolment.id, academicYearId: found.id, unitId: enrolment.unitId,
            feeConfigurationId: configuration?.amount.eq(charged) ? configuration.id : null,
            academicYearName: enrolment.year.name, unitName: enrolment.unit.name, description, amount: charged, currency: c.currency, assignedOn: day(assignedOn), assignedByUserId: c.school.userId,
          },
        });
        await this.fees.record(c.tx, 'FEE_ASSIGNMENT_CHANGED', schoolId, c.school.userId, {
          action: 'imported', assignmentId: row.id, enrollmentId: enrolment.id, studentId: student.id, academicYear: enrolment.year.name, class: enrolment.unit.name, amount: fmt(row.amount), currency: c.currency,
        });
        return row.id;
      },
    };
  }

  private async payment(c: Context, values: Values): Promise<Plan> {
    const refused = await this.wrongCurrency(c, values);
    if (refused) return refused;
    const schoolId = c.school.schoolId;
    const student = await findStudent(c, values.admissionNumber);
    if (!student) return invalid(`No student has the admission number ${values.admissionNumber as string}`);
    const found = await findYear(c, String(values.academicYear));
    if (!found) return invalid(`There is no academic year called "${values.academicYear as string}"`);
    const match = await enrolmentIn(c, student.id, found.id, values.unit as string | undefined);
    if (!match.enrollment) return invalid(match.problem!);
    const assignment = await c.tx.feeAssignment.findFirst({ where: { schoolId, enrollmentId: match.enrollment.id, supersededAt: null } });
    if (!assignment) return invalid('No fee has been charged for that enrolment. Import or assign the fee first; a payment cannot stand on its own.');
    const method = await c.tx.feePaymentMethod.findFirst({ where: { schoolId, nameKey: nameKeyOf(String(values.method)) } });
    if (!method || method.status !== 'ACTIVE') return invalid(`"${values.method as string}" is not one of the school's active payment methods`);
    const referenceKey = identifierKeyOf(String(values.reference));
    if (!referenceKey) return invalid('Payment reference needs letters or numbers: it is how a repeated import is recognised');
    const notes = [values.receiptNumber && `Original receipt: ${values.receiptNumber as string}`, values.notes as string | undefined].filter(Boolean).join('. ');
    const input = check(paymentSchema, { amount: values.amount, paidOn: values.paidOn, methodId: method.id, reference: values.reference, payerName: values.payerName, notes: notes || undefined }, PAYMENT_FIELDS);
    if ('plan' in input) return input.plan;
    const paidOn = values.paidOn as string;
    if (paidOn > c.today) return invalid('Payment date cannot be in the future');

    const key = `${method.id}:${referenceKey}`;
    const earlier = await c.tx.feePayment.findFirst({ where: { schoolId, methodId: method.id, referenceKey }, include: { reversal: true }, orderBy: { recordedAt: 'desc' } });
    if (earlier) {
      const same = earlier.assignmentId === assignment.id && earlier.amount.eq(input.data.amount) && isoOf(earlier.paidOn) === paidOn;
      if (same && !earlier.reversal) return skip(key, 'This payment is already recorded');
      if (same) return conflict('This payment was recorded and then reversed; it is not recorded again by import', key);
      if (!earlier.reversal) return conflict(`The reference "${values.reference as string}" is already recorded for a different ${method.name} payment`, key);
    }
    const paid = (await totalsFor(c.tx, schoolId, [assignment.id])).get(assignment.id)!.paid;
    // While previewing, payments higher up the file count against the same balance.
    const slot = `paid:${assignment.id}`;
    const planned = c.preview ? ((c.pending.get(slot) as InstanceType<typeof Money>) ?? new Money(0)) : new Money(0);
    const outstanding = new Money(assignment.amount).minus(paid).minus(planned);
    if (new Money(input.data.amount).gt(outstanding)) return conflict(`The payment is more than the ${fmt(outstanding)} ${assignment.currency} still owed on this fee`, key);
    if (c.preview) c.pending.set(slot, planned.plus(input.data.amount));
    return {
      outcome: 'CREATE', keys: [key],
      apply: async () => (await this.payments.insert(c.tx, schoolId, assignment.id, c.school.userId, input.data, { historical: true })).id,
    };
  }
}
