import { Injectable } from '@nestjs/common';
import { conflict, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import { AttendanceSupport } from './attendance-support.js';

@Injectable()
export class AttendanceConfigService {
  constructor(private readonly s: AttendanceSupport) {}

  async view(schoolId: string) {
    if ((await this.s.prisma.attendanceSettings.count({ where: { schoolId } })) === 0 || (await this.s.prisma.attendanceStatus.count({ where: { schoolId } })) === 0) {
      await this.s.write(schoolId, (tx) => this.s.ensureDefaults(tx, schoolId));
    }
    const [settings, statuses, sessions, closures, profile] = await Promise.all([
      this.s.prisma.attendanceSettings.findUniqueOrThrow({ where: { schoolId } }),
      this.s.prisma.attendanceStatus.findMany({ where: { schoolId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.s.prisma.attendanceSession.findMany({ where: { schoolId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.s.prisma.attendanceClosure.findMany({ where: { schoolId }, orderBy: { date: 'desc' }, take: 200 }),
      this.s.prisma.schoolProfile.findUnique({ where: { schoolId }, select: { workingDays: true } }),
    ]);
    return {
      mode: settings.mode,
      workingDays: profile?.workingDays ?? [1, 2, 3, 4, 5],
      statuses: statuses.map((x) => ({ id: x.id, name: x.name, description: x.description, countsAs: x.countsAs, active: x.active, sortOrder: x.sortOrder })),
      sessions: sessions.map((x) => ({ id: x.id, name: x.name, active: x.active, sortOrder: x.sortOrder })),
      closures: closures.map((x) => ({ id: x.id, date: isoDate(x.date), reason: x.reason })),
    };
  }

  async setMode(schoolId: string, actorUserId: string, mode: 'DAILY' | 'SESSION') {
    await this.s.write(schoolId, async (tx) => {
      await this.s.ensureDefaults(tx, schoolId);
      const before = await tx.attendanceSettings.findUniqueOrThrow({ where: { schoolId } });
      if (mode === 'SESSION' && (await tx.attendanceSession.count({ where: { schoolId, active: true } })) === 0) {
        throw conflict('NO_ATTENDANCE_SESSIONS', 'Add at least one attendance session before switching to session-based attendance');
      }
      if (before.mode === mode) return;
      await tx.attendanceSettings.update({ where: { schoolId }, data: { mode, updatedByUserId: actorUserId, updatedAt: new Date() } });
      await this.s.record(tx, 'ATTENDANCE_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'mode_changed', before: before.mode, after: mode });
    });
    return this.view(schoolId);
  }

  async createStatus(schoolId: string, actorUserId: string, input: { name: string; description?: string | null; countsAs: 'PRESENT' | 'ABSENT' | 'EXCLUDED'; sortOrder?: number }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        await this.s.ensureDefaults(tx, schoolId);
        const nameKey = this.s.nameKey(input.name);
        if (await tx.attendanceStatus.findFirst({ where: { schoolId, nameKey }, select: { id: true } })) throw conflict('ATTENDANCE_STATUS_EXISTS', `"${input.name}" already exists`);
        const row = await tx.attendanceStatus.create({ data: { schoolId, name: input.name, nameKey, description: input.description ?? null, countsAs: input.countsAs, sortOrder: input.sortOrder ?? 100 } });
        await this.s.record(tx, 'ATTENDANCE_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'status_created', statusId: row.id, name: row.name, countsAs: row.countsAs });
      });
    } catch (error) {
      throw uniqueViolation(error, 'ATTENDANCE_STATUS_EXISTS', `"${input.name}" already exists`);
    }
    return this.view(schoolId);
  }

  async updateStatus(schoolId: string, id: string, actorUserId: string, input: { name?: string; description?: string | null; countsAs?: 'PRESENT' | 'ABSENT' | 'EXCLUDED'; active?: boolean; sortOrder?: number }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const current = await tx.attendanceStatus.findFirst({ where: { id, schoolId } });
        if (!current) throw notFound('Attendance status');
        const nameKey = input.name ? this.s.nameKey(input.name) : current.nameKey;
        if (nameKey !== current.nameKey && (await tx.attendanceStatus.findFirst({ where: { schoolId, nameKey, id: { not: id } }, select: { id: true } }))) {
          throw conflict('ATTENDANCE_STATUS_EXISTS', `"${input.name}" already exists`);
        }
        const saved = await tx.attendanceStatus.update({ where: { id }, data: { name: input.name, nameKey, description: input.description, countsAs: input.countsAs, active: input.active, sortOrder: input.sortOrder } });
        await this.s.record(tx, 'ATTENDANCE_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: 'status_updated', statusId: id, name: saved.name,
          changed: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined),
          ...(input.countsAs && input.countsAs !== current.countsAs ? { countsAsBefore: current.countsAs, countsAsAfter: input.countsAs } : {}),
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'ATTENDANCE_STATUS_EXISTS', 'That name already exists');
    }
    return this.view(schoolId);
  }

  async createSession(schoolId: string, actorUserId: string, input: { name: string; sortOrder?: number }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        await this.s.ensureDefaults(tx, schoolId);
        const nameKey = this.s.nameKey(input.name);
        if (await tx.attendanceSession.findFirst({ where: { schoolId, nameKey }, select: { id: true } })) throw conflict('ATTENDANCE_SESSION_EXISTS', `"${input.name}" already exists`);
        const row = await tx.attendanceSession.create({ data: { schoolId, name: input.name, nameKey, sortOrder: input.sortOrder ?? 100 } });
        await this.s.record(tx, 'ATTENDANCE_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'session_created', sessionId: row.id, name: row.name });
      });
    } catch (error) {
      throw uniqueViolation(error, 'ATTENDANCE_SESSION_EXISTS', `"${input.name}" already exists`);
    }
    return this.view(schoolId);
  }

  async updateSession(schoolId: string, id: string, actorUserId: string, input: { name?: string; active?: boolean; sortOrder?: number }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const current = await tx.attendanceSession.findFirst({ where: { id, schoolId } });
        if (!current) throw notFound('Attendance session');
        const nameKey = input.name ? this.s.nameKey(input.name) : current.nameKey;
        if (nameKey !== current.nameKey && (await tx.attendanceSession.findFirst({ where: { schoolId, nameKey, id: { not: id } }, select: { id: true } }))) {
          throw conflict('ATTENDANCE_SESSION_EXISTS', `"${input.name}" already exists`);
        }
        if (input.active === false) {
          const settings = await tx.attendanceSettings.findUnique({ where: { schoolId } });
          const others = await tx.attendanceSession.count({ where: { schoolId, active: true, id: { not: id } } });
          if (settings?.mode === 'SESSION' && others === 0) throw conflict('NO_ATTENDANCE_SESSIONS', 'Session-based attendance needs at least one active session. Switch to daily attendance first.');
        }
        const saved = await tx.attendanceSession.update({ where: { id }, data: { name: input.name, nameKey, active: input.active, sortOrder: input.sortOrder } });
        await this.s.record(tx, 'ATTENDANCE_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: 'session_updated', sessionId: id, name: saved.name, changed: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined),
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'ATTENDANCE_SESSION_EXISTS', 'That name already exists');
    }
    return this.view(schoolId);
  }

  async addClosure(schoolId: string, actorUserId: string, input: { date: string; reason: string }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const date = toDate(input.date);
        if (await tx.attendanceClosure.findFirst({ where: { schoolId, date }, select: { id: true } })) throw conflict('CLOSURE_EXISTS', 'That date is already marked as a non-school day');
        if (await tx.attendanceRegister.findFirst({ where: { schoolId, date }, select: { id: true } })) {
          throw invalid('date', 'Attendance has already been recorded on that date');
        }
        const row = await tx.attendanceClosure.create({ data: { schoolId, date, reason: input.reason, createdByUserId: actorUserId } });
        await this.s.record(tx, 'ATTENDANCE_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'closure_added', closureId: row.id, date: input.date, reason: input.reason });
      });
    } catch (error) {
      throw uniqueViolation(error, 'CLOSURE_EXISTS', 'That date is already marked as a non-school day');
    }
    return this.view(schoolId);
  }

  async removeClosure(schoolId: string, id: string, actorUserId: string) {
    await this.s.write(schoolId, async (tx) => {
      const row = await tx.attendanceClosure.findFirst({ where: { id, schoolId } });
      if (!row) throw notFound('Non-school day');
      await tx.attendanceClosure.delete({ where: { id } });
      await this.s.record(tx, 'ATTENDANCE_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'closure_removed', closureId: id, date: isoDate(row.date) });
    });
    return this.view(schoolId);
  }
}
