import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { inject } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  DocumentStorage,
  StorageObjectNotFoundError,
  StorageUnavailableError,
} from '../src/storage/document-storage.js';
import { S3DocumentStorage } from '../src/storage/s3-document-storage.js';
import { MemoryDocumentStorage } from './support/memory-storage.js';
import { as, type Client, details, PDF, PNG, people, submittedRegistration } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, truncateAll } from './support/test-app.js';

const config = inject('storageConfig');
const UNREACHABLE = 'http://127.0.0.1:9';

/** Fetches a response body as bytes. */
const bytesOf = (req: ReturnType<Client['get']>) =>
  req.buffer(true).parse((res, done) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });

describe('Document storage', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;
  let storage: S3DocumentStorage;
  let s3: S3Client;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    fixtures = new Fixtures(prisma);
    migrator = await connectMigrator();
    storage = new S3DocumentStorage(config);
    s3 = new S3Client({
      region: config.STORAGE_REGION,
      endpoint: config.STORAGE_ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: config.STORAGE_ACCESS_KEY_ID, secretAccessKey: config.STORAGE_SECRET_ACCESS_KEY },
    });
  });
  beforeEach(() => truncateAll(migrator));
  afterAll(async () => {
    storage?.destroy();
    s3?.destroy();
    await migrator?.end();
    await app?.close();
  });

  /** Every object stored for a registration. */
  const objectsOf = async (registrationId: string) => {
    const listed = await s3.send(
      new ListObjectsV2Command({ Bucket: config.STORAGE_BUCKET, Prefix: `registrations/${registrationId}/` }),
    );
    return (listed.Contents ?? []).map(({ Key }) => Key as string);
  };

  async function draft() {
    const world = await people(app, fixtures);
    const id = (await world.registrant.client.post('/registrations').send(details()).expect(201)).body.id as string;
    return { ...world, id, base: `/registrations/${id}` };
  }

  describe('where document contents live', () => {
    it('keeps the bytes in object storage and only metadata in PostgreSQL', async () => {
      const { registrant, id, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'school_registration_certificate', PDF).expect(201);

      const { rows: columns } = await migrator.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'registration_documents'`,
      );
      expect(columns.map((c) => c.column_name)).not.toContain('data');

      const row = await prisma.registrationDocument.findUniqueOrThrow({ where: { id: uploaded.body.id } });
      expect(row.storageKey).toMatch(new RegExp(`^registrations/${id}/[0-9a-f-]{36}$`));
      expect(row).toMatchObject({ sizeBytes: PDF.length, contentType: 'application/pdf', uploadedByUserId: registrant.user.id });
      expect(Buffer.compare(await storage.get(row.storageKey), PDF)).toBe(0);
      expect(await objectsOf(id)).toEqual([row.storageKey]);
    });

    it('gives each upload its own key, even for identical files', async () => {
      const { registrant, id, base } = await draft();
      await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const keys = await objectsOf(id);
      expect(new Set(keys).size).toBe(2);
    });

    it('never reveals where a document is stored', async () => {
      const { registrant, admin, id, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'school_registration_certificate', PDF).expect(201);
      await registrant.client.upload(`${base}/documents`, 'representative_id', PNG, 'image/png').expect(201);
      await registrant.client.post(`${base}/submit`).expect(200);
      const key = (await prisma.registrationDocument.findUniqueOrThrow({ where: { id: uploaded.body.id } })).storageKey;
      const location = new URL(config.STORAGE_ENDPOINT!);

      const download = await bytesOf(registrant.client.get(`${base}/documents/${uploaded.body.id}/content`)).expect(200);
      const bodies = [
        JSON.stringify(uploaded.body),
        JSON.stringify((await registrant.client.get(base).expect(200)).body),
        JSON.stringify((await admin.client.get(`/platform/registrations/${id}`).expect(200)).body),
        JSON.stringify((await admin.client.get(`/platform/registrations/${id}/history`).expect(200)).body),
        JSON.stringify(download.headers),
      ];
      for (const text of bodies) {
        expect(text).not.toContain(key);
        expect(text).not.toContain('storageKey');
        expect(text).not.toContain(config.STORAGE_BUCKET);
        expect(text).not.toContain(location.host);
      }
      // The API serves the bytes itself: no redirect to a storage address.
      expect(download.headers.location).toBeUndefined();
    });

    it('is closed to anyone who is not signed in to storage: the object cannot be fetched anonymously', async () => {
      const { registrant, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const key = (await prisma.registrationDocument.findUniqueOrThrow({ where: { id: uploaded.body.id } })).storageKey;
      const response = await fetch(`${config.STORAGE_ENDPOINT}/${config.STORAGE_BUCKET}/${key}`);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });

    it('does not record the key in the audit trail', async () => {
      const { registrant, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const key = (await prisma.registrationDocument.findUniqueOrThrow({ where: { id: uploaded.body.id } })).storageKey;
      const events = await prisma.auditEvent.findMany();
      expect(JSON.stringify(events)).not.toContain(key);
    });
  });

  describe('retrieval and access control', () => {
    it('returns exactly the uploaded bytes, as an attachment', async () => {
      const { registrant, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'representative_id', PNG, 'image/png', 'id.png').expect(201);
      const response = await bytesOf(registrant.client.get(`${base}/documents/${uploaded.body.id}/content`)).expect(200);
      expect(Buffer.compare(response.body as Buffer, PNG)).toBe(0);
      expect(response.headers['content-type']).toMatch(/image\/png/);
      expect(response.headers['content-disposition']).toMatch(/^attachment; filename="id.png"/);
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('refuses downloads to anyone without access, before storage is read', async () => {
      const { registrant, other, person, id, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const path = `${base}/documents/${uploaded.body.id}/content`;
      const platformPath = `/platform/registrations/${id}/documents/${uploaded.body.id}/content`;
      const reader = await person('reader@platform.test', 'Reader', ['platform.registrations.read']);
      const outsider = await person('outsider@platform.test', 'Outsider', ['platform.dashboard.read']);

      await as(app).get(path).expect(401);
      await as(app).get(platformPath).expect(401);
      await other.client.get(path).expect(404);
      await other.client.get(platformPath).expect(403);
      await outsider.client.get(platformPath).expect(403);
      await reader.client.get(path).expect(404); // Not the registrant's route.
      expect((await bytesOf(reader.client.get(platformPath)).expect(200)).body).toEqual(PDF);
    });

    it('cannot be used to read another registration’s document by mixing identifiers', async () => {
      const { registrant, other, base } = await draft();
      const mine = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const theirId = (await other.client.post('/registrations').send({ name: 'Another School Entirely' }).expect(201)).body.id as string;
      await other.client.get(`/registrations/${theirId}/documents/${mine.body.id}/content`).expect(404);
    });

    it('keeps the object when a document is removed, and still serves it to the platform', async () => {
      const { registrant, admin, id, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      await registrant.client.delete(`${base}/documents/${uploaded.body.id}`).expect(204);

      await registrant.client.get(`${base}/documents/${uploaded.body.id}/content`).expect(404);
      expect((await objectsOf(id)).length).toBe(1);
      const row = await prisma.registrationDocument.findUniqueOrThrow({ where: { id: uploaded.body.id } });
      expect(row.removedAt).not.toBeNull();
      const response = await bytesOf(admin.client.get(`/platform/registrations/${id}/documents/${uploaded.body.id}/content`)).expect(200);
      expect(Buffer.compare(response.body as Buffer, PDF)).toBe(0);
    });

    it('never changes a stored object: uploads are new objects, not overwrites', async () => {
      const { registrant, id, base } = await draft();
      const first = await registrant.client.upload(`${base}/documents`, 'other', PDF, 'application/pdf', 'a.pdf').expect(201);
      const [keyBefore] = await objectsOf(id);
      const before = await storage.get(keyBefore);
      await registrant.client.delete(`${base}/documents/${first.body.id}`).expect(204);
      await registrant.client.upload(`${base}/documents`, 'other', PNG, 'image/png', 'b.png').expect(201);
      expect(Buffer.compare(await storage.get(keyBefore), before)).toBe(0);
      expect((await objectsOf(id)).length).toBe(2);
    });
  });

  describe('invalid uploads', () => {
    it.each([
      ['a file that is not what it claims', Buffer.from('<html>not a pdf</html>'), 'application/pdf', 415],
      ['an empty file', Buffer.alloc(0), 'application/pdf', 400],
      ['an unsupported type', Buffer.from('plain'), 'text/plain', 415],
      ['a PDF declared as an image', PDF, 'image/png', 415],
    ])('stores nothing for %s', async (_name, bytes, contentType, status) => {
      const { registrant, id, base } = await draft();
      await registrant.client.upload(`${base}/documents`, 'other', bytes, contentType).expect(status);
      expect(await objectsOf(id)).toEqual([]);
      expect(await prisma.registrationDocument.count()).toBe(0);
    });

    it('stores nothing for a file over 5 MiB', async () => {
      const { registrant, id, base } = await draft();
      const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024)]);
      await registrant.client.upload(`${base}/documents`, 'other', big).expect(413);
      expect(await objectsOf(id)).toEqual([]);
    });

    it('stores nothing for someone who may not upload', async () => {
      const { registrant, other, id, base } = await draft();
      await other.client.upload(`${base}/documents`, 'other', PDF).expect(404);
      await as(app).upload(`${base}/documents`, 'other', PDF).expect(401);
      expect(await objectsOf(id)).toEqual([]);

      // Nor once the registration is no longer editable.
      const submitted = await submittedRegistration(registrant.client, { name: 'Second School Limited', identifiers: [{ scheme: 'gh.ges', value: 'GES/2024/0099' }] });
      await registrant.client.upload(`/registrations/${submitted}/documents`, 'other', PDF).expect(409);
      expect((await objectsOf(submitted)).length).toBe(2);
    });

    it('removes the object again when the document cannot be recorded', async () => {
      const { registrant, id, base } = await draft();
      for (let i = 0; i < 20; i++) await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(409);
      expect((await objectsOf(id)).length).toBe(20);
      expect(await prisma.registrationDocument.count()).toBe(20);
    });
  });

  describe('objects that are missing or altered', () => {
    it('reports a missing object clearly, without failing the registration', async () => {
      const { registrant, admin, id, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const key = (await prisma.registrationDocument.findUniqueOrThrow({ where: { id: uploaded.body.id } })).storageKey;
      await storage.delete(key);

      const response = await registrant.client.get(`${base}/documents/${uploaded.body.id}/content`).expect(404);
      expect(response.body).toMatchObject({ code: 'DOCUMENT_CONTENT_MISSING' });
      expect(JSON.stringify(response.body)).not.toContain(key);
      await admin.client.get(`/platform/registrations/${id}/documents/${uploaded.body.id}/content`).expect(404);
      // The record is intact: it can still be viewed, and removed so the file can be uploaded again.
      expect((await registrant.client.get(base).expect(200)).body.documents).toHaveLength(1);
      await registrant.client.delete(`${base}/documents/${uploaded.body.id}`).expect(204);
      await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
    });

    it.each([
      ['replaced', () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('tampered\n'.repeat(20))])],
      ['truncated', () => PDF.subarray(0, 20)],
    ])('does not serve an object that was %s in storage', async (_name, altered) => {
      const { registrant, admin, id, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const key = (await prisma.registrationDocument.findUniqueOrThrow({ where: { id: uploaded.body.id } })).storageKey;
      await storage.put(key, altered(), { contentType: 'application/pdf' });

      const response = await registrant.client.get(`${base}/documents/${uploaded.body.id}/content`).expect(500);
      expect(response.body).toMatchObject({ code: 'DOCUMENT_CONTENT_CORRUPT' });
      expect(response.text).not.toContain('tampered');
      await admin.client.get(`/platform/registrations/${id}/documents/${uploaded.body.id}/content`).expect(500);
    });
  });

  describe('when storage is unavailable', () => {
    let down: NestExpressApplication;
    beforeAll(async () => {
      down = await createTestApp({ STORAGE_ENDPOINT: UNREACHABLE });
    });
    afterAll(() => down?.close());

    it('refuses an upload, and records nothing', async () => {
      const { registrant, base } = await draft();
      const session = registrant.session;
      const response = await as(down, session).upload(`${base}/documents`, 'other', PDF).expect(503);
      expect(response.body).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
      expect(JSON.stringify(response.body)).not.toContain('127.0.0.1');

      expect(await prisma.registrationDocument.count()).toBe(0);
      expect(await prisma.auditEvent.count({ where: { type: 'DOCUMENT_UPLOADED' } })).toBe(0);
      // The registration is unaffected and uploading works once storage is back.
      await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
    });

    it('refuses a download but not the rest of the registration', async () => {
      const { registrant, id, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const broken = as(down, registrant.session);

      const response = await broken.get(`${base}/documents/${uploaded.body.id}/content`).expect(503);
      expect(response.body).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
      await broken.get(base).expect(200);
      await broken.get('/registrations').expect(200);
      expect(await objectsOf(id)).toHaveLength(1);
    });

    it('still lets reviewers decide on documents, which needs no file access', async () => {
      const { registrant, admin } = await draft();
      const id = await submittedRegistration(registrant.client, { name: 'Review While Down School', identifiers: [{ scheme: 'gh.ges', value: 'GES/2024/0098' }] });
      const broken = as(down, admin.session);
      await broken.post(`/platform/registrations/${id}/start-review`).expect(200);
      const detail = (await broken.get(`/platform/registrations/${id}`).expect(200)).body;
      await broken.post(`/platform/registrations/${id}/documents/${detail.documents[0].id}/review`).send({ status: 'ACCEPTED' }).expect(200);
    });

    it('is reported by the readiness check, without detail', async () => {
      const response = await as(down).get('/health/ready').expect(503);
      expect(response.body).toEqual({ status: 'error', checks: { database: 'up', storage: 'down' } });
      await as(down).get('/health').expect(200);
    });
  });

  describe('S3DocumentStorage', () => {
    const key = () => `contract/${crypto.randomUUID()}`;

    it('stores, returns and deletes objects', async () => {
      const k = key();
      await storage.put(k, PDF, { contentType: 'application/pdf' });
      expect(Buffer.compare(await storage.get(k), PDF)).toBe(0);
      await storage.delete(k);
      await expect(storage.get(k)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
      await expect(storage.delete(k)).resolves.toBeUndefined(); // Deleting what is not there succeeds.
    });

    it('overwrites by key, and keeps different keys apart', async () => {
      const a = key();
      const b = key();
      await storage.put(a, PDF, { contentType: 'application/pdf' });
      await storage.put(b, PNG, { contentType: 'image/png' });
      expect(Buffer.compare(await storage.get(a), PDF)).toBe(0);
      expect(Buffer.compare(await storage.get(b), PNG)).toBe(0);
    });

    it('can check that the bucket is usable', async () => {
      await expect(storage.check()).resolves.toBeUndefined();
      const missing = new S3DocumentStorage({ ...config, STORAGE_BUCKET: 'a-bucket-that-does-not-exist' });
      await expect(missing.check()).rejects.toBeInstanceOf(StorageUnavailableError);
      missing.destroy();
    });

    it('tells an unreachable store apart from a missing object', async () => {
      const unreachable = new S3DocumentStorage({ ...config, STORAGE_ENDPOINT: UNREACHABLE });
      await expect(unreachable.get(key())).rejects.toBeInstanceOf(StorageUnavailableError);
      await expect(unreachable.put(key(), PDF, { contentType: 'application/pdf' })).rejects.toBeInstanceOf(StorageUnavailableError);
      await expect(unreachable.delete(key())).rejects.toBeInstanceOf(StorageUnavailableError);
      unreachable.destroy();
    });

    it('does not mistake refused credentials for a missing object', async () => {
      const refused = new S3DocumentStorage({ ...config, STORAGE_SECRET_ACCESS_KEY: 'not-the-secret' });
      await expect(refused.get(key())).rejects.toBeInstanceOf(StorageUnavailableError);
      await expect(refused.put(key(), PDF, { contentType: 'application/pdf' })).rejects.toBeInstanceOf(StorageUnavailableError);
      refused.destroy();
    });
  });

  describe('changing provider', () => {
    it('needs no change to registration or review code: another implementation runs the same workflow', async () => {
      const memory = new MemoryDocumentStorage();
      const other = await createTestApp({}, [], (builder) => builder.overrideProvider(DocumentStorage).useValue(memory));
      try {
        const world = await people(other, new Fixtures(other.get(PrismaService)));
        const id = await submittedRegistration(world.registrant.client);
        expect(memory.objects.size).toBe(2);

        await world.admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);
        const detail = (await world.admin.client.get(`/platform/registrations/${id}`).expect(200)).body;
        const response = await bytesOf(
          world.admin.client.get(`/platform/registrations/${id}/documents/${detail.documents[0].id}/content`),
        ).expect(200);
        expect([PDF.length, PNG.length]).toContain((response.body as Buffer).length);
        // The workflow ran entirely against the other store.
        expect(await objectsOf(id)).toEqual([]);
      } finally {
        await other.close();
      }
    });
  });
});
