import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { unzipSync } from 'fflate';
import type pg from 'pg';
import request from 'supertest';
import { vi } from 'vitest';
import { AuditService } from '../src/audit/audit.service.js';
import { ExportService } from '../src/data/export/export.service.js';
import { verifyBytes } from './support/verify-package.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DocumentStorage, StorageObjectNotFoundError, StorageUnavailableError } from '../src/storage/document-storage.js';
import { ALL_SCHOOL_PERMISSIONS, csv, dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

const MiB = 1024 * 1024;

describe('Exports: completeness, limits and failures', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let storage: DocumentStorage;
  let exporter: ExportService;
  let d: ReturnType<typeof dataWorld>;
  // A working directory of this file's own, so that what is left behind can be counted.
  const systemTmp = process.env.TMPDIR;
  const work = mkdtempSync(join(tmpdir(), 'export-spec-'));
  const leftBehind = () => readdirSync(work).filter((n) => n.startsWith('smsys-export-'));

  beforeAll(async () => {
    process.env.TMPDIR = work;
    app = await createTestApp();
    prisma = app.get(PrismaService);
    storage = app.get(DocumentStorage);
    exporter = app.get(ExportService);
    migrator = await connectMigrator();
    d = dataWorld(app);
  });
  beforeEach(() => truncateAll(migrator));
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
    if (systemTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = systemTmp;
    rmSync(work, { recursive: true, force: true });
  });
  type World = Awaited<ReturnType<typeof d.world>>;
  type Actor = World['admin'];

  const limit = (key: string, value: number) => {
    const config = app.get(ConfigService);
    const real = config.get.bind(config) as (k: string) => unknown;
    vi.spyOn(config, 'get').mockImplementation(((k: string) => (k === key ? value : real(k))) as never);
  };
  const students = async (w: World, count = 3) => {
    await d.run(w, 'STUDENTS', csv('Admission number,First name,Last name', ...Array.from({ length: count }, (_, i) => `S${i},Pupil,Number${i}`)));
    return prisma.student.findMany({ where: { schoolId: w.id }, orderBy: { admissionNumber: 'asc' } });
  };
  async function document(w: World, studentId: string, bytes: Buffer) {
    const id = randomUUID();
    const key = `schools/${w.id}/students/${id}`;
    await storage.put(key, bytes, { contentType: 'application/pdf' });
    await prisma.studentDocument.create({ data: { id, schoolId: w.id, studentId, category: 'Other', title: 'Paper', fileName: 'p.pdf', contentType: 'application/pdf', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), storageKey: key } });
    return id;
  }
  const ask = (w: World, body: object = { kind: 'FULL_SCHOOL', format: 'ZIP' }, who: Actor = w.admin) => who.client.post(`${w.base}/exports`).send(body);
  const view = async (w: World, id: string) => (await w.admin.client.get(`${w.base}/exports/${id}`).expect(200)).body;
  async function make(w: World, body?: object) {
    const { id } = (await ask(w, body).expect(201)).body;
    while ((await view(w, id)).status === 'QUEUED') await exporter.next();
    return view(w, id);
  }
  const fileOf = (w: World, id: string, who: Actor = w.admin) =>
    who.client.get(`${w.base}/exports/${id}/file`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c)).on('end', () => done(null, Buffer.concat(chunks)));
    });
  const download = async (w: World, id: string) => (await fileOf(w, id).expect(200)).body as Buffer;
  const linesOf = (entries: Record<string, Uint8Array>, path: string) =>
    new TextDecoder().decode(entries[path]).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  const stored = (w: World, id: string) => storage.get(`schools/${w.id}/exports/${id}`);
  /** Never offered as a file: not ready, nothing stored, nothing to download, nothing left on disk. */
  async function expectNoPackage(w: World, id: string) {
    expect(await view(w, id)).toMatchObject({ status: 'FAILED', sizeBytes: null, sha256: null, expiresAt: null });
    await expect(stored(w, id)).rejects.toThrow(StorageObjectNotFoundError);
    await fileOf(w, id).expect(409);
    expect(leftBehind()).toEqual([]);
  }

  describe('the full school package', () => {
    it('accounts for every table that belongs to a school', async () => {
      const w = await d.world();
      const made = await make(w);
      const entries = unzipSync(await download(w, made.id));
      const included = Object.keys(entries).filter((p) => p.startsWith('data/')).map((p) => p.split('/')[2].replace('.jsonl', ''));
      const { rows } = await migrator.query<{ table_name: string }>(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'school_id'`);
      // Platform-owned, or credentials of a person's device.
      const excluded = ['school_registrations', 'push_subscriptions', 'notification_unsubscribe_links'];
      expect(rows.map((r) => r.table_name).filter((t) => !included.includes(t) && !excluded.includes(t))).toEqual([]);
      for (const table of excluded) expect(included).not.toContain(table);
    });

    it('carries the school’s own history, and neither the platform’s records nor another school’s', async () => {
      const w = await d.world();
      const other = await d.world('Rival School');
      await students(w);
      await students(other);
      const reviewer = await d.fixtures.user({ email: 'reviewer@platform.test', fullName: 'Platform Reviewer' });
      await prisma.school.update({ where: { id: w.id }, data: { statusReason: 'PRIVATE-REVIEW-NOTE' } });
      const audit = app.get(AuditService);
      await audit.record({ type: 'SCHOOL_STATUS_CHANGED', schoolId: w.id, actorUserId: reviewer.id, metadata: { from: 'OPERATIONAL', to: 'SUSPENDED', reason: 'PRIVATE-SUSPENSION-REASON' } });
      await audit.record({ type: 'REGISTRATION_APPROVED', schoolId: w.id, actorUserId: reviewer.id, metadata: { note: 'PRIVATE-APPROVAL-NOTE' } });
      await audit.record({ type: 'LOGIN_FAILED', metadata: { email: 'PLATFORM-WIDE' } });
      const role = await prisma.schoolRole.findFirstOrThrow({ where: { schoolId: w.id } });
      await prisma.schoolInvitation.create({ data: { schoolId: w.id, email: 'invitee@example.test', fullName: 'In Vitee', schoolRoleId: role.id, tokenHash: 'SECRET-TOKEN-HASH', expiresAt: new Date(Date.now() + 86_400_000), invitedByUserId: w.admin.user.id } });

      const made = await make(w);
      expect(made.status).toBe('READY');
      const bytes = await download(w, made.id);
      const { problems, manifest } = await verifyBytes(bytes);
      expect(problems).toEqual([]);
      const entries = unzipSync(bytes);
      const events = linesOf(entries, 'data/audit/audit_events.jsonl');
      expect(events).toHaveLength(manifest!.recordCounts.audit_events);
      const inDatabase = await prisma.auditEvent.findMany({ where: { schoolId: w.id, type: { not: 'REGISTRATION_APPROVED' } } });
      // Everything of the school's up to the snapshot: what comes after is the record of this export and download.
      const later = new Set(['EXPORT_GENERATED', 'EXPORT_DOWNLOADED']);
      const inOrder = (ids: unknown[]) => ids.map(String).sort((a, b) => a.localeCompare(b));
      expect(inOrder(events.map((e) => e.id))).toEqual(inOrder(inDatabase.filter((e) => !later.has(e.type)).map((e) => e.id)));
      const status = events.find((e) => e.type === 'SCHOOL_STATUS_CHANGED')!;
      expect(status).toMatchObject({ actor_user_id: reviewer.id, actor_is_member: false, school_id: w.id, metadata: { from: 'OPERATIONAL', to: 'SUSPENDED' } });
      expect(status).toHaveProperty('occurred_at');
      expect(status).not.toHaveProperty('registration_id');
      expect(events.find((e) => e.type === 'IMPORT_APPROVED')).toMatchObject({ actor_user_id: w.admin.user.id, actor_is_member: true });
      const text = Object.values(entries).map((v) => new TextDecoder().decode(v)).join('');
      expect(text).not.toMatch(/PRIVATE-|PLATFORM-WIDE|SECRET-TOKEN|Platform Reviewer|token_hash|password|storage_key/);
      expect(text).not.toContain(other.id);
      for (const file of manifest!.files) expect(linesOf(entries, file.path), file.path).toHaveLength(file.records!);
      expect(manifest!.recordCounts).toMatchObject({ students: 3, school_invitations: 1, import_jobs: 1, import_rows: 3, export_jobs: 1 });
      expect(linesOf(entries, 'data/data/import_rows.jsonl')[0]).not.toHaveProperty('cells');
      expect(manifest!.files.find((f) => f.path === 'data/audit/audit_events.jsonl')).toMatchObject({ module: 'audit', dependsOn: expect.arrayContaining(['data/school/schools.jsonl', 'data/school/users.jsonl']) });
    });

    it('needs the permission to see each kind of history it carries', async () => {
      const w = await d.world();
      for (const missing of ['school.history.read', 'school.notifications.history.read', 'school.imports.read', 'school.exports.full']) {
        const who = await d.member(w.id, ALL_SCHOOL_PERMISSIONS().filter((k) => k !== missing));
        expect((await ask(w, undefined, who).expect(403)).body.message, missing).toBeDefined();
      }
    });

    it('is written and served without ever being whole in memory', async () => {
      const w = await d.world();
      const [student] = await students(w, 1);
      const count = 60;
      const size = 5 * MiB;
      for (let i = 0; i < count; i++) await document(w, student.id, randomBytes(size));
      limit('EXPORT_MAX_BYTES', 400 * MiB);
      const held = () => process.memoryUsage().arrayBuffers + process.memoryUsage().heapUsed;
      const before = held();
      let peak = before;
      const sample = () => (peak = Math.max(peak, held()));
      // A plain wrapper, not a spy: a spy keeps every value it returns, which would hold every document itself.
      const get = storage.get.bind(storage);
      storage.get = async (key) => {
        const bytes = await get(key);
        sample();
        return bytes;
      };
      const timer = setInterval(sample, 5);
      try {
        const made = await make(w);
        expect(made.status).toBe('READY');
        expect(made.sizeBytes).toBeGreaterThan(count * size);
        const file = await exporter.download({ schoolId: w.id, userId: w.admin.user.id, membershipId: w.admin.membership.id, schoolStatus: 'APPROVED' } as never, made.id);
        const hash = createHash('sha256');
        for await (const chunk of file.handle.createReadStream()) {
          hash.update(chunk as Buffer);
          sample();
        }
        expect(hash.digest('hex')).toBe(made.sha256);
      } finally {
        clearInterval(timer);
        storage.get = get;
      }
      console.log(`Package of ${Math.round((count * size) / MiB)} MiB: memory grew by at most ${Math.round((peak - before) / MiB)} MiB`);
      expect(peak - before).toBeLessThan((count * size) / 2);
      expect(leftBehind()).toEqual([]);
    }, 180_000);
  });

  describe('limits and failures', () => {
    it('allows a file of exactly the limit and refuses one byte more', async () => {
      const w = await d.world();
      await students(w);
      const body = { kind: 'students', format: 'CSV' };
      const first = await make(w, body);
      limit('EXPORT_MAX_BYTES', first.sizeBytes);
      expect(await make(w, body)).toMatchObject({ status: 'READY', sizeBytes: first.sizeBytes });
      vi.restoreAllMocks();
      limit('EXPORT_MAX_BYTES', first.sizeBytes - 1);
      const over = await make(w, body);
      expect(over.error).toMatch(/larger than/);
      await expectNoPackage(w, over.id);
    });

    it('stops a full package that passes the size or row limit, keeping nothing', async () => {
      const w = await d.world();
      const [student] = await students(w);
      await document(w, student.id, randomBytes(2 * MiB));
      limit('EXPORT_MAX_BYTES', MiB);
      const big = await make(w);
      expect(big.error).toMatch(/1 MiB/);
      await expectNoPackage(w, big.id);
      vi.restoreAllMocks();
      limit('EXPORT_PACKAGE_MAX_ROWS', 2);
      const rows = await make(w);
      expect(rows.error).toMatch(/limit for one table/);
      await expectNoPackage(w, rows.id);
    });

    it('keeps ordinary exports’ row limit out of the package, and refuses a stored file that was altered', async () => {
      const w = await d.world();
      const [student] = await students(w);
      await document(w, student.id, randomBytes(1000));
      limit('EXPORT_MAX_ROWS', 1);
      expect(await make(w)).toMatchObject({ status: 'READY' });
      vi.restoreAllMocks();
      const { storageKey } = await prisma.studentDocument.findFirstOrThrow({ where: { schoolId: w.id } });
      await storage.put(storageKey, randomBytes(1000), { contentType: 'application/pdf' });
      const altered = await make(w);
      expect(altered.error).toMatch(/does not match its checksum/);
      await expectNoPackage(w, altered.id);
    });

    it('gives up after three failed storage writes, and recovers from a passing one', async () => {
      const w = await d.world();
      await students(w);
      const put = vi.spyOn(storage, 'putFile').mockRejectedValue(new StorageUnavailableError('put', new Error('down')));
      const { id } = (await ask(w).expect(201)).body;
      await exporter.next();
      expect(await view(w, id)).toMatchObject({ status: 'QUEUED', error: 'The export could not be generated' });
      await fileOf(w, id).expect(409);
      await exporter.next();
      await exporter.next();
      expect(put).toHaveBeenCalledTimes(3);
      await expectNoPackage(w, id);
      expect(await exporter.next()).toBe(false);
      put.mockRestore();
      vi.spyOn(storage, 'putFile').mockRejectedValueOnce(new StorageUnavailableError('put', new Error('blip')));
      expect(await make(w)).toMatchObject({ status: 'READY', error: null });
    });

    it('cleans up when generation is interrupted while reading or after storing', async () => {
      const w = await d.world();
      const [student] = await students(w);
      await document(w, student.id, randomBytes(1000));
      await document(w, student.id, randomBytes(1000));
      const get = storage.get.bind(storage);
      let reads = 0;
      vi.spyOn(storage, 'get').mockImplementation((key) => (++reads % 2 === 0 ? Promise.reject(new StorageUnavailableError('get', new Error('cut'))) : get(key)));
      const half = await make(w);
      expect(reads).toBe(6);
      await expectNoPackage(w, half.id);
      vi.restoreAllMocks();

      // The file reached storage but the record of it could not be committed.
      const audit = app.get(AuditService);
      const record = audit.record.bind(audit);
      vi.spyOn(audit, 'record').mockImplementation((event, client) => (event.type === 'EXPORT_GENERATED' ? Promise.reject(new Error('audit down')) : record(event, client)));
      const lost = await make(w);
      await expectNoPackage(w, lost.id);
    });

    it('removes working files a crash left behind, and only old ones', async () => {
      const stale = join(work, 'smsys-export-stale');
      const fresh = join(work, 'smsys-export-fresh');
      mkdirSync(stale);
      mkdirSync(fresh);
      const old = new Date(Date.now() - 7 * 3_600_000);
      utimesSync(stale, old, old);
      await exporter.purge();
      expect([existsSync(stale), existsSync(fresh)]).toEqual([false, true]);
      rmSync(fresh, { recursive: true });
    });

    it('serves only a live, intact file, to someone allowed, of their own school', async () => {
      const w = await d.world();
      const other = await d.world('Rival School');
      await students(w);
      const made = await make(w);
      await download(w, made.id);
      expect(leftBehind()).toEqual([]);

      await request(app.getHttpServer()).get(`${w.base}/exports/${made.id}/file`).expect(401);
      const noDownload = await d.member(w.id, ALL_SCHOOL_PERMISSIONS().filter((k) => k !== 'school.exports.download'));
      await fileOf(w, made.id, noDownload).expect(403);
      const noFees = await d.member(w.id, ALL_SCHOOL_PERMISSIONS().filter((k) => k !== 'school.fees.payments.read'));
      await fileOf(w, made.id, noFees).expect(403);
      // Another school's administrator: not through their school, and not through this one.
      await fileOf(other, made.id).expect(404);
      await fileOf(w, made.id, other.admin).expect(404);
      await other.admin.client.get(`${other.base}/exports/${made.id}`).expect(404);

      await storage.put(`schools/${w.id}/exports/${made.id}`, Buffer.from('changed'), { contentType: 'application/zip' });
      expect((await w.admin.client.get(`${w.base}/exports/${made.id}/file`).expect(409)).body.code).toBe('EXPORT_CORRUPT');
      expect(leftBehind()).toEqual([]);

      await migrator.query(`UPDATE export_jobs SET expires_at = now() - interval '1 second' WHERE id = $1`, [made.id]);
      expect((await view(w, made.id)).status).toBe('EXPIRED');
      await w.admin.client.get(`${w.base}/exports/${made.id}/file`).expect(409);
      await exporter.purge();
      await expect(stored(w, made.id)).rejects.toThrow(StorageObjectNotFoundError);
    });
  });
});
