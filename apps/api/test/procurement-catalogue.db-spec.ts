import type { NestExpressApplication } from '@nestjs/platform-express';
import { unzipSync } from 'fflate';
import type pg from 'pg';
import { ProcurementPermissions as P } from '../src/access/permissions/procurement.permissions.js';
import { ExportService } from '../src/data/export/export.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DocumentStorage } from '../src/storage/document-storage.js';
import { dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(64, 9)]);

describe('Procurement supply catalogue', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let storage: DocumentStorage;
  let d: ReturnType<typeof dataWorld>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    storage = app.get(DocumentStorage);
    migrator = await connectMigrator();
    d = dataWorld(app);
  });
  beforeEach(() => truncateAll(migrator));
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  async function world(name = 'Bright Academy') {
    const school = await d.world(name);
    const reader = await d.member(school.id, [P.CATALOGUE_READ]);
    const base = `${school.base}/procurement`;
    const admin = school.admin.client;
    const category = async (categoryName = 'Stationery') => (await admin.post(`${base}/categories`).send({ name: categoryName }).expect(201)).body.id as string;
    const item = async (categoryId: string, itemName = 'Chalk', extra: object = {}) =>
      (await admin.post(`${base}/items`).send({ name: itemName, categoryId, unit: 'box', ...extra }).expect(201)).body as ItemBody;
    return { ...school, base, admin, reader: reader.client, category, item };
  }
  interface ItemBody { id: string; name: string; unit: string; description: string | null; status: string; updatedAt: string; image: { updatedAt: string } | null; category: { id: string; status: string }; createdBy: string | null; updatedBy: string | null }

  const events = async (schoolId: string) =>
    (await prisma.auditEvent.findMany({ where: { schoolId, type: 'PROCUREMENT_CATALOGUE_CHANGED' }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] }))
      .map((e) => ({ actorUserId: e.actorUserId, ...(e.metadata as { action: string; itemId?: string; categoryId?: string; changes?: object }) }));
  const imageKey = async (id: string) => (await prisma.procurementItem.findUniqueOrThrow({ where: { id } })).imageStorageKey;

  describe('permissions', () => {
    it('lets a reader look and nothing else', async () => {
      const w = await world();
      const categoryId = await w.category();
      const { id } = await w.item(categoryId);
      for (const path of ['categories', 'units', 'items', `items/${id}`]) await w.reader.get(`${w.base}/${path}`).expect(200);
      await w.reader.post(`${w.base}/categories`).send({ name: 'Sports' }).expect(403);
      await w.reader.patch(`${w.base}/categories/${categoryId}`).send({ status: 'INACTIVE' }).expect(403);
      await w.reader.delete(`${w.base}/categories/${categoryId}`).expect(403);
      await w.reader.post(`${w.base}/items`).send({ name: 'Pen', categoryId, unit: 'each' }).expect(403);
      await w.reader.patch(`${w.base}/items/${id}`).send({ name: 'Pen' }).expect(403);
      await w.reader.delete(`${w.base}/items/${id}`).expect(403);
      await w.reader.put(`${w.base}/items/${id}/image`).set('Content-Type', 'image/png').send(PNG).expect(403);
      await w.reader.delete(`${w.base}/items/${id}/image`).expect(403);
    });

    it('refuses someone with neither permission, and a change without the CSRF token', async () => {
      const w = await world();
      const nobody = await d.member(w.id, ['school.profile.read']);
      await nobody.client.get(`${w.base}/categories`).expect(403);
      await nobody.client.get(`${w.base}/items`).expect(403);
      const admin = await d.member(w.id, [P.CATALOGUE_READ, P.CATALOGUE_MANAGE]);
      const { default: request } = await import('supertest');
      const login = await request(app.getHttpServer()).post('/auth/login').set('Origin', 'http://localhost:3000')
        .send({ email: admin.user.email, password: 'correct horse battery', school: (await prisma.school.findUniqueOrThrow({ where: { id: w.id } })).slug }).expect(200);
      await request(app.getHttpServer()).post(`${w.base}/categories`).set('Origin', 'http://localhost:3000').set('Cookie', login.headers['set-cookie']).send({ name: 'Sports' }).expect(403);
    });

    it('keeps one school’s catalogue out of another’s reach', async () => {
      const [mine, theirs] = [await world('Mine'), await world('Theirs')];
      const foreignCategory = await theirs.category();
      const foreign = await theirs.item(foreignCategory);
      const ownCategory = await mine.category();
      const own = await mine.item(ownCategory);
      // Their ids under my school's address.
      await mine.admin.get(`${mine.base}/items/${foreign.id}`).expect(404);
      await mine.admin.patch(`${mine.base}/items/${foreign.id}`).send({ name: 'Taken' }).expect(404);
      await mine.admin.delete(`${mine.base}/items/${foreign.id}`).expect(404);
      await mine.admin.put(`${mine.base}/items/${foreign.id}/image`).set('Content-Type', 'image/png').send(PNG).expect(404);
      await mine.admin.patch(`${mine.base}/categories/${foreignCategory}`).send({ name: 'Taken' }).expect(404);
      await mine.admin.delete(`${mine.base}/categories/${foreignCategory}`).expect(404);
      await mine.admin.post(`${mine.base}/items`).send({ name: 'Pen', categoryId: foreignCategory, unit: 'each' }).expect(400);
      await mine.admin.patch(`${mine.base}/items/${own.id}`).send({ categoryId: foreignCategory }).expect(400);
      // Their address at all.
      await mine.admin.get(`${theirs.base}/items`).expect(404);
      expect((await mine.admin.get(`${mine.base}/items`).expect(200)).body.items.map((i: ItemBody) => i.id)).toEqual([own.id]);
    });
  });

  describe('categories', () => {
    it('are created, renamed, switched off and on, and counted', async () => {
      const w = await world();
      const id = await w.category('  Stationery ');
      await w.item(id);
      await w.admin.patch(`${w.base}/categories/${id}`).send({ name: 'Office supplies', status: 'INACTIVE' }).expect(200);
      expect((await w.admin.get(`${w.base}/categories`).expect(200)).body.items).toEqual([expect.objectContaining({ id, name: 'Office supplies', status: 'INACTIVE', itemCount: 1 })]);
      expect((await w.admin.get(`${w.base}/categories?status=ACTIVE`).expect(200)).body.items).toEqual([]);
      await w.admin.patch(`${w.base}/categories/${id}`).send({ status: 'ACTIVE' }).expect(200);
      expect((await w.admin.get(`${w.base}/categories?search=office`).expect(200)).body.items).toHaveLength(1);
      expect((await events(w.id)).map((e) => e.action)).toEqual(['category_created', 'item_created', 'category_updated', 'category_deactivated', 'category_activated']);
    });

    it('have one name each in a school, however it is written, and another school may use it', async () => {
      const [w, other] = [await world('Mine'), await world('Theirs')];
      await w.category('Art & Craft');
      const sports = await w.category('Sports');
      for (const name of ['art & craft', 'Art  Craft', 'ART-CRAFT']) {
        expect((await w.admin.post(`${w.base}/categories`).send({ name }).expect(409)).body.code).toBe('CATEGORY_NAME_TAKEN');
      }
      await w.admin.patch(`${w.base}/categories/${sports}`).send({ name: 'Art & Craft' }).expect(409);
      await other.category('Art & Craft');
    });

    it('refuse names that are empty, too long, or nothing to read, and unknown fields', async () => {
      const w = await world();
      for (const body of [{}, { name: '' }, { name: ' ' }, { name: 'a' }, { name: 'x'.repeat(61) }, { name: '!!!' }, { name: 'Two\nlines' }, { name: 'Sports', parentId: null }]) {
        await w.admin.post(`${w.base}/categories`).send(body).expect(400);
      }
    });

    it('are deleted only when empty', async () => {
      const w = await world();
      const used = await w.category('Used');
      const empty = await w.category('Empty');
      await w.item(used);
      expect((await w.admin.delete(`${w.base}/categories/${used}`).expect(409)).body.code).toBe('CATEGORY_IN_USE');
      await w.admin.delete(`${w.base}/categories/${empty}`).expect(200);
      await w.admin.delete(`${w.base}/categories/${empty}`).expect(404);
    });

    it('when inactive, take no new or moved items and leave their own as they are', async () => {
      const w = await world();
      const closing = await w.category('Closing');
      const open = await w.category('Open');
      const kept = await w.item(closing, 'Kept');
      const elsewhere = await w.item(open, 'Elsewhere');
      await w.admin.patch(`${w.base}/categories/${closing}`).send({ status: 'INACTIVE' }).expect(200);

      await w.admin.post(`${w.base}/items`).send({ name: 'New', categoryId: closing, unit: 'box' }).expect(400);
      await w.admin.patch(`${w.base}/items/${elsewhere.id}`).send({ categoryId: closing }).expect(400);
      const after = (await w.admin.get(`${w.base}/items/${kept.id}`).expect(200)).body as ItemBody;
      expect(after).toMatchObject({ status: 'ACTIVE', category: { id: closing, status: 'INACTIVE' } });
      // Still editable where it is, and can be moved out.
      await w.admin.patch(`${w.base}/items/${kept.id}`).send({ name: 'Kept and renamed', categoryId: closing }).expect(200);
      await w.admin.patch(`${w.base}/items/${kept.id}`).send({ categoryId: open }).expect(200);
      await w.admin.patch(`${w.base}/items/${kept.id}`).send({ categoryId: closing }).expect(400);
    });
  });

  describe('items', () => {
    it('are created and edited, recording who and only what was sent', async () => {
      const w = await world();
      const categoryId = await w.category();
      const made = await w.item(categoryId, 'Exercise book', { description: 'Ruled, 80 pages', unit: '  Pack   of 10 ' });
      expect(made).toMatchObject({ unit: 'Pack of 10', description: 'Ruled, 80 pages', status: 'ACTIVE', image: null });
      expect(made.createdBy).toBeTruthy();
      const renamed = (await w.admin.patch(`${w.base}/items/${made.id}`).send({ name: 'Exercise book A4' }).expect(200)).body as ItemBody;
      expect(renamed).toMatchObject({ name: 'Exercise book A4', description: 'Ruled, 80 pages', unit: 'Pack of 10' });
      const cleared = (await w.admin.patch(`${w.base}/items/${made.id}`).send({ description: null }).expect(200)).body as ItemBody;
      expect(cleared.description).toBeNull();
      // An update that changes nothing records nothing.
      await w.admin.patch(`${w.base}/items/${made.id}`).send({ name: 'Exercise book A4' }).expect(200);
      const log = await events(w.id);
      expect(log.map((e) => e.action)).toEqual(['category_created', 'item_created', 'item_updated', 'item_updated']);
      expect(log[2]).toMatchObject({ itemId: made.id, actorUserId: w.admin ? expect.any(String) : null, changes: { name: { from: 'Exercise book', to: 'Exercise book A4' } } });
      expect(Object.keys(log[2].changes!)).toEqual(['name']);
    });

    it('are switched off and on without losing anything', async () => {
      const w = await world();
      const { id } = await w.item(await w.category(), 'Chalk', { description: 'White' });
      expect((await w.admin.patch(`${w.base}/items/${id}`).send({ status: 'INACTIVE' }).expect(200)).body).toMatchObject({ status: 'INACTIVE', description: 'White' });
      expect((await w.admin.patch(`${w.base}/items/${id}`).send({ status: 'ACTIVE' }).expect(200)).body.status).toBe('ACTIVE');
      expect((await events(w.id)).map((e) => e.action).slice(-2)).toEqual(['item_deactivated', 'item_activated']);
    });

    it('keep one spelling of a unit, and offer those in use', async () => {
      const w = await world();
      const categoryId = await w.category();
      await w.item(categoryId, 'First', { unit: 'Gallon' });
      expect((await w.item(categoryId, 'Second', { unit: 'gallon' })).unit).toBe('Gallon');
      expect((await w.item(categoryId, 'Third', { unit: 'BOX' })).unit).toBe('box');
      const units = (await w.reader.get(`${w.base}/units`).expect(200)).body.items as string[];
      expect(units).toEqual(expect.arrayContaining(['Gallon', 'box', 'ream']));
    });

    it('refuse bad input, duplicate names and stale edits', async () => {
      const w = await world();
      const categoryId = await w.category();
      const chalk = await w.item(categoryId, 'Chalk');
      const good = { name: 'Pen', categoryId, unit: 'each' };
      for (const bad of [{ name: '' }, { name: '???' }, { unit: '' }, { unit: 'x'.repeat(31) }, { description: 'x'.repeat(1001) }, { categoryId: undefined }, { categoryId: 'nope' }, { price: 3 }, { imageStorageKey: 'x' }]) {
        await w.admin.post(`${w.base}/items`).send({ ...good, ...bad }).expect(400);
      }
      expect((await w.admin.post(`${w.base}/items`).send({ ...good, name: ' chalk ' }).expect(409)).body.code).toBe('ITEM_NAME_TAKEN');
      await w.admin.patch(`${w.base}/items/${chalk.id}`).send({ name: 'Chalk 2', expectedUpdatedAt: chalk.updatedAt }).expect(200);
      expect((await w.admin.patch(`${w.base}/items/${chalk.id}`).send({ name: 'Chalk 3', expectedUpdatedAt: chalk.updatedAt }).expect(409)).body.code).toBe('STALE_UPDATE');
      await w.admin.get(`${w.base}/items/not-a-uuid`).expect(400);
    });

    it('are searched, filtered and paged', async () => {
      const w = await world();
      const paper = await w.category('Paper');
      const sport = await w.category('Sport');
      await w.item(paper, 'A4 paper');
      await w.item(paper, 'Card', { description: 'Thick paper for covers' });
      const ball = await w.item(sport, 'Football');
      await w.admin.patch(`${w.base}/items/${ball.id}`).send({ status: 'INACTIVE' }).expect(200);
      const names = async (query: string) => (await w.reader.get(`${w.base}/items?${query}`).expect(200)).body.items.map((i: ItemBody) => i.name);
      expect(await names('')).toEqual(['A4 paper', 'Card', 'Football']);
      expect(await names('search=PAPER')).toEqual(['A4 paper', 'Card']);
      expect(await names(`categoryId=${sport}`)).toEqual(['Football']);
      expect(await names('status=INACTIVE')).toEqual(['Football']);
      expect(await names(`status=ACTIVE&categoryId=${sport}`)).toEqual([]);
      expect((await w.reader.get(`${w.base}/items?pageSize=2&page=2`).expect(200)).body).toMatchObject({ total: 3, page: 2, items: [{ name: 'Football' }] });
      await w.reader.get(`${w.base}/items?status=GONE`).expect(400);
    });

    it('are deleted unless a request refers to them', async () => {
      const w = await world();
      const categoryId = await w.category();
      const used = await w.item(categoryId, 'Used');
      const spare = await w.item(categoryId, 'Spare');
      const userId = w.admin ? (await prisma.procurementItem.findUniqueOrThrow({ where: { id: used.id } })).createdByUserId! : '';
      const staff = await prisma.staff.create({ data: { schoolId: w.id, firstName: 'Ama', lastName: 'Mensah', userId } });
      const request = await prisma.procurementRequest.create({ data: { schoolId: w.id, requesterStaffId: staff.id, requesterUserId: userId, reason: 'x', currency: 'GHS' } });
      await prisma.procurementRequestLine.create({ data: { schoolId: w.id, requestId: request.id, position: 1, itemId: used.id, description: 'Used', unit: 'box', quantity: '1' } });
      expect((await w.admin.delete(`${w.base}/items/${used.id}`).expect(409)).body.code).toBe('ITEM_IN_USE');
      await w.admin.delete(`${w.base}/items/${spare.id}`).expect(200);
      await w.admin.get(`${w.base}/items/${spare.id}`).expect(404);
      // Renaming the item leaves what was asked for as it was worded.
      await w.admin.patch(`${w.base}/items/${used.id}`).send({ name: 'Renamed' }).expect(200);
      expect((await prisma.procurementRequestLine.findFirstOrThrow({ where: { requestId: request.id } })).description).toBe('Used');
    });
  });

  describe('images', () => {
    it('are added, served, replaced and removed, leaving nothing behind', async () => {
      const w = await world();
      const { id } = await w.item(await w.category());
      const path = `${w.base}/items/${id}/image`;
      const added = (await w.admin.put(path).set('Content-Type', 'image/png').send(PNG).expect(200)).body as ItemBody;
      expect(added.image).not.toBeNull();
      expect(JSON.stringify(added)).not.toMatch(/schools\/|storage/i);
      const first = (await imageKey(id))!;
      expect(first.startsWith(`schools/${w.id}/procurement/items/${id}/image/`)).toBe(true);
      const served = await w.reader.get(path).expect(200);
      expect(served.headers['content-type']).toContain('image/png');
      expect(Buffer.from(served.body as Buffer).equals(PNG)).toBe(true);

      await w.admin.put(path).set('Content-Type', 'image/jpeg').send(JPEG).expect(200);
      await expect(storage.get(first)).rejects.toThrow();
      const second = (await imageKey(id))!;
      await w.admin.delete(path).expect(200);
      await expect(storage.get(second)).rejects.toThrow();
      await w.reader.get(path).expect(404);
      await w.admin.delete(path).expect(404);
      expect((await events(w.id)).map((e) => e.action).slice(-3)).toEqual(['item_image_added', 'item_image_replaced', 'item_image_removed']);
    });

    it('go with a deleted item', async () => {
      const w = await world();
      const { id } = await w.item(await w.category());
      await w.admin.put(`${w.base}/items/${id}/image`).set('Content-Type', 'image/png').send(PNG).expect(200);
      const key = (await imageKey(id))!;
      await w.admin.delete(`${w.base}/items/${id}`).expect(200);
      await expect(storage.get(key)).rejects.toThrow();
    });

    it('must be a real PNG or JPEG of at most 1 MiB, and a failed store changes nothing', async () => {
      const w = await world();
      const { id } = await w.item(await w.category());
      const path = `${w.base}/items/${id}/image`;
      await w.admin.put(path).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4')).expect(415);
      await w.admin.put(path).set('Content-Type', 'image/png').send(JPEG).expect(415);
      await w.admin.put(path).set('Content-Type', 'image/png').send(Buffer.concat([PNG, Buffer.alloc(1024 * 1024)])).expect(413);
      vi.spyOn(storage, 'put').mockRejectedValueOnce(new Error('down'));
      await w.admin.put(path).set('Content-Type', 'image/png').send(PNG).expect(503);
      expect(await imageKey(id)).toBeNull();
    });

    it('is included in the full school export, without its storage location', async () => {
      const w = await world();
      const { id } = await w.item(await w.category());
      await w.admin.put(`${w.base}/items/${id}/image`).set('Content-Type', 'image/png').send(PNG).expect(200);
      const school = `/schools/${w.id}`;
      const made = (await w.admin.post(`${school}/exports`).send({ kind: 'FULL_SCHOOL', format: 'ZIP' }).expect(201)).body;
      const exporter = app.get(ExportService);
      while (await exporter.next());
      const file = await w.admin.get(`${school}/exports/${made.id}/file`).buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c)).on('end', () => done(null, Buffer.concat(chunks)));
      }).expect(200);
      const entries = unzipSync(file.body as Buffer);
      expect(Buffer.from(entries[`documents/procurement_items/photo-${id}`]).equals(PNG)).toBe(true);
      expect(new TextDecoder().decode(entries['data/procurement/procurement_items.jsonl'])).not.toMatch(/image_storage_key|\/image\//);
    });
  });

  describe('changes made at the same moment', () => {
    it('make one category of one name', async () => {
      const w = await world();
      const results = await Promise.all(Array.from({ length: 4 }, () => w.admin.post(`${w.base}/categories`).send({ name: 'Sports' })));
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 409, 409, 409]);
    });

    it('never leave a new item in a category that was deactivated first', async () => {
      const w = await world();
      const categoryId = await w.category();
      const other = await connectMigrator();
      try {
        await other.query('BEGIN');
        await other.query(`UPDATE procurement_categories SET status = 'INACTIVE' WHERE id = $1`, [categoryId]);
        // Past the API's own check: the database holds the rule, waiting for the deactivation to finish.
        const insert = prisma.procurementItem.create({ data: { schoolId: w.id, categoryId, name: 'Late', nameKey: 'late', unit: 'box' } }).then(() => 'accepted', (e: Error) => e.message);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await other.query('COMMIT');
        expect(await insert).toMatch(/inactive category/);
      } finally {
        await other.end();
      }
    });

    it('cannot empty a category while an item is being put into it', async () => {
      const w = await world();
      const categoryId = await w.category();
      const [created, removed] = await Promise.all([
        w.admin.post(`${w.base}/items`).send({ name: 'Racing', categoryId, unit: 'box' }),
        w.admin.delete(`${w.base}/categories/${categoryId}`),
      ]);
      // Whichever went first, the other is refused: never an item without its category.
      expect([[201, 409], [400, 200]]).toContainEqual([created.status, removed.status]);
    });
  });

  it('shows catalogue changes in the school’s history', async () => {
    const w = await world();
    await w.category();
    const history = (await w.admin.get(`/schools/${w.id}/configuration-history`).expect(200)).body.events as { type: string }[];
    expect(history.map((e) => e.type)).toContain('PROCUREMENT_CATALOGUE_CHANGED');
  });
});
