import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { status } from '../src/cli/ops-status.js';
import { verifyStorage } from '../src/cli/verify-storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DocumentStorage } from '../src/storage/document-storage.js';
import { people, PDF, submittedRegistration } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, truncateAll } from './support/test-app.js';

describe('operations tools', () => {
  let app: NestExpressApplication;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await createTestApp();
    migrator = await connectMigrator();
    await truncateAll(migrator);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  it('finds missing, altered and unreferenced files without changing anything', async () => {
    const { registrant } = await people(app, new Fixtures(app.get(PrismaService)));
    await submittedRegistration(registrant.client);
    const storage = app.get(DocumentStorage);
    const config = inject('storageConfig');
    const check = () => verifyStorage(inject('appDatabaseUrl'), config, { deep: true, orphans: true });

    const before = await check();
    expect(before).toMatchObject({ missing: [], altered: [] });
    expect(before.referenced).toBeGreaterThanOrEqual(2);

    const rows = await app.get(PrismaService).registrationDocument.findMany({ orderBy: { id: 'asc' } });
    await storage.delete(rows[0].storageKey);
    const changed = Buffer.from(PDF);
    changed[changed.length - 1] ^= 1; // the same size, different bytes
    await storage.put(rows[1].storageKey, rows[1].contentType === 'application/pdf' ? changed : Buffer.alloc(rows[1].sizeBytes, 2), { contentType: rows[1].contentType });
    await storage.put('unreferenced/leftover', Buffer.from('x'), { contentType: 'text/plain' });

    const after = await check();
    expect(after.missing).toEqual([`registration_documents ${rows[0].id}`]);
    expect(after.altered).toEqual([`registration_documents ${rows[1].id}`]);
    expect(after.orphans).toContain('unreferenced/leftover');
  });

  it('reports queue and connection counts, and names what needs attention', async () => {
    const quiet = await status(inject('appDatabaseUrl'));
    expect(quiet.alerts).toEqual([]);
    expect(Object.values(quiet.values).every(Number.isInteger)).toBe(true);
    await migrator.query(`INSERT INTO audit_events (id, type, metadata) VALUES (gen_random_uuid(), 'LOGIN_ATTEMPTS_SUPPRESSED', '{}')`);
    expect((await status(inject('appDatabaseUrl'))).alerts).toEqual(['refusedSignInBurstsLastHour']);
  });
});
