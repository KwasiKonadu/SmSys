import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { ProcurementRecordStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import { matchesSignature } from '../registrations/registration-documents.service.js';
import { assertFresh, changesOf, conflict, invalid, notFound, SchoolConfigService } from '../school-config/config-support.js';
import { storageUnavailable, uniqueViolation } from '../staff/staff-support.js';
import { DocumentStorage, StorageObjectNotFoundError } from '../storage/document-storage.js';
import type { CategoryUpdate, ItemInput, ItemQuery, ItemUpdate } from './catalogue-schemas.js';

export const ITEM_IMAGE_MAX_BYTES = 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg'];
/** Offered when choosing a unit, alongside those the school already uses. Any other may be typed. */
const COMMON_UNITS = ['bag', 'bottle', 'box', 'carton', 'dozen', 'each', 'kilogram', 'litre', 'metre', 'pack', 'pair', 'ream', 'roll', 'set'];

type Tx = Prisma.TransactionClient;
const NO_IMAGE = { imageStorageKey: null, imageContentType: null, imageSizeBytes: null, imageSha256: null, imageUpdatedAt: null };

const itemInclude = { category: { select: { id: true, name: true, status: true } } } satisfies Prisma.ProcurementItemInclude;
type Item = Prisma.ProcurementItemGetPayload<{ include: typeof itemInclude }>;

/** What leaves the API: never where an image is stored. */
const present = (item: Item) => ({
  id: item.id,
  name: item.name,
  description: item.description,
  unit: item.unit,
  status: item.status,
  category: item.category,
  image: item.imageStorageKey ? { updatedAt: item.imageUpdatedAt! } : null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

/**
 * The school's own supply catalogue: categories, items and an item's picture. Every write takes the school's
 * configuration lock, so two changes never judge the same state; the database holds the same rules besides.
 */
@Injectable()
export class CatalogueService {
  private readonly logger = new Logger('Catalogue');

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SchoolConfigService,
    private readonly storage: DocumentStorage,
  ) {}

  private record(tx: Tx, schoolId: string, actorUserId: string, action: string, ids: { categoryId?: string; itemId?: string }, name: string, extra: Record<string, Prisma.InputJsonValue> = {}) {
    return this.config.record(tx, 'PROCUREMENT_CATALOGUE_CHANGED', schoolId, actorUserId, { action, name, ...ids, ...extra });
  }

  // --- Categories ---------------------------------------------------------

  async categories(schoolId: string, q: { search?: string; status?: ProcurementRecordStatus }) {
    const rows = await this.prisma.procurementCategory.findMany({
      where: { schoolId, ...(q.status && { status: q.status }), ...(q.search && { name: { contains: q.search, mode: 'insensitive' } }) },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: { _count: { select: { items: true } } },
    });
    return { items: rows.map((c) => ({ id: c.id, name: c.name, status: c.status, itemCount: c._count.items, createdAt: c.createdAt, updatedAt: c.updatedAt })) };
  }

  private async assertCategoryNameFree(tx: Tx, schoolId: string, name: string, except?: string) {
    const taken = await tx.procurementCategory.findFirst({ where: { schoolId, nameKey: nameKeyOf(name), ...(except && { id: { not: except } }) }, select: { name: true } });
    if (taken) throw conflict('CATEGORY_NAME_TAKEN', `A category called "${taken.name}" already exists`);
  }

  createCategory(schoolId: string, actorUserId: string, input: { name: string }) {
    return this.config.write(schoolId, async (tx) => {
      await this.assertCategoryNameFree(tx, schoolId, input.name);
      const category = await tx.procurementCategory.create({ data: { schoolId, name: input.name, nameKey: nameKeyOf(input.name) } });
      await this.record(tx, schoolId, actorUserId, 'category_created', { categoryId: category.id }, category.name);
      return { id: category.id };
    });
  }

  updateCategory(schoolId: string, actorUserId: string, id: string, input: CategoryUpdate) {
    return this.config.write(schoolId, async (tx) => {
      const before = await tx.procurementCategory.findFirst({ where: { id, schoolId } });
      if (!before) throw notFound('Category');
      assertFresh(before.updatedAt, input.expectedUpdatedAt);
      const renamed = input.name !== undefined && input.name !== before.name;
      const switched = input.status !== undefined && input.status !== before.status;
      if (!renamed && !switched) return { id };
      if (renamed) await this.assertCategoryNameFree(tx, schoolId, input.name!, id);
      // The items in it are left exactly as they are.
      const saved = await tx.procurementCategory.update({
        where: { id },
        data: { ...(renamed && { name: input.name, nameKey: nameKeyOf(input.name!) }), ...(switched && { status: input.status }) },
      });
      if (renamed) await this.record(tx, schoolId, actorUserId, 'category_updated', { categoryId: id }, saved.name, { changes: changesOf({ name: before.name }, { name: saved.name }) });
      if (switched) await this.record(tx, schoolId, actorUserId, saved.status === 'ACTIVE' ? 'category_activated' : 'category_deactivated', { categoryId: id }, saved.name);
      return { id };
    });
  }

  removeCategory(schoolId: string, actorUserId: string, id: string) {
    return this.config.write(schoolId, async (tx) => {
      const category = await tx.procurementCategory.findFirst({ where: { id, schoolId }, include: { _count: { select: { items: true } } } });
      if (!category) throw notFound('Category');
      if (category._count.items > 0) {
        throw conflict('CATEGORY_IN_USE', `${category._count.items} item(s) are in this category. Move them elsewhere first, or make the category inactive.`);
      }
      await tx.procurementCategory.delete({ where: { id } });
      await this.record(tx, schoolId, actorUserId, 'category_deleted', { categoryId: id }, category.name);
      return { deleted: true };
    });
  }

  // --- Items --------------------------------------------------------------

  async items(schoolId: string, q: ItemQuery) {
    const where: Prisma.ProcurementItemWhereInput = {
      schoolId,
      ...(q.categoryId && { categoryId: q.categoryId }),
      ...(q.status && { status: q.status }),
      ...(q.search && { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { description: { contains: q.search, mode: 'insensitive' } }] }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.procurementItem.findMany({ where, include: itemInclude, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.procurementItem.count({ where }),
    ]);
    return { items: rows.map(present), total, page: q.page, pageSize: q.pageSize };
  }

  async item(schoolId: string, id: string) {
    const item = await this.prisma.procurementItem.findFirst({ where: { id, schoolId }, include: itemInclude });
    if (!item) throw notFound('Item');
    const ids = [item.createdByUserId, item.updatedByUserId].filter((v): v is string => !!v);
    const names = new Map((await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
    return { ...present(item), createdBy: names.get(item.createdByUserId ?? '') ?? null, updatedBy: names.get(item.updatedByUserId ?? '') ?? null };
  }

  async units(schoolId: string) {
    const used = await this.prisma.procurementItem.findMany({ where: { schoolId }, distinct: ['unit'], select: { unit: true } });
    const all = new Map([...COMMON_UNITS, ...used.map((u) => u.unit)].map((u) => [u.toLowerCase(), u]));
    return { items: [...all.values()].sort((a, b) => a.localeCompare(b)) };
  }

  /** The spelling the school already uses, so "Box" and "box" do not both appear. */
  private async unitAsKnown(tx: Tx, schoolId: string, unit: string) {
    const used = await tx.procurementItem.findFirst({ where: { schoolId, unit: { equals: unit, mode: 'insensitive' } }, orderBy: { createdAt: 'asc' }, select: { unit: true } });
    return used?.unit ?? COMMON_UNITS.find((u) => u === unit.toLowerCase()) ?? unit;
  }

  /** The category something is being put into: this school's, and open to new items. */
  private async assertCanHold(tx: Tx, schoolId: string, categoryId: string) {
    const category = await tx.procurementCategory.findFirst({ where: { id: categoryId, schoolId }, select: { status: true, name: true } });
    if (!category) throw invalid('categoryId', 'Choose a category of this school');
    if (category.status !== 'ACTIVE') throw invalid('categoryId', `"${category.name}" is inactive, so no item can be added to it`);
  }

  private async assertItemNameFree(tx: Tx, schoolId: string, name: string, except?: string) {
    const taken = await tx.procurementItem.findFirst({ where: { schoolId, nameKey: nameKeyOf(name), ...(except && { id: { not: except } }) }, select: { name: true } });
    if (taken) throw conflict('ITEM_NAME_TAKEN', `An item called "${taken.name}" already exists`);
  }

  async createItem(schoolId: string, actorUserId: string, input: ItemInput) {
    const id = await this.config.write(schoolId, async (tx) => {
      await this.assertCanHold(tx, schoolId, input.categoryId);
      await this.assertItemNameFree(tx, schoolId, input.name);
      try {
        const item = await tx.procurementItem.create({
          data: {
            schoolId, categoryId: input.categoryId, name: input.name, nameKey: nameKeyOf(input.name), description: input.description ?? null,
            unit: await this.unitAsKnown(tx, schoolId, input.unit), createdByUserId: actorUserId, updatedByUserId: actorUserId,
          },
        });
        await this.record(tx, schoolId, actorUserId, 'item_created', { itemId: item.id, categoryId: input.categoryId }, item.name);
        return item.id;
      } catch (error) {
        throw uniqueViolation(error, 'ITEM_NAME_TAKEN', `An item called "${input.name}" already exists`);
      }
    });
    return this.item(schoolId, id);
  }

  async updateItem(schoolId: string, actorUserId: string, id: string, input: ItemUpdate) {
    const { expectedUpdatedAt, status, ...rest } = input;
    // A field that was not sent is left alone; only `null` clears one.
    const fields = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) as typeof rest;
    await this.config.write(schoolId, async (tx) => {
      const before = await tx.procurementItem.findFirst({ where: { id, schoolId } });
      if (!before) throw notFound('Item');
      assertFresh(before.updatedAt, expectedUpdatedAt);
      const unit = fields.unit === undefined || fields.unit === before.unit ? undefined : await this.unitAsKnown(tx, schoolId, fields.unit);
      const changes = changesOf(before as unknown as Record<string, unknown>, { ...fields, ...(unit !== undefined && { unit }) } as Record<string, unknown>);
      const switched = status !== undefined && status !== before.status;
      const edited = Object.keys(changes).length > 0;
      if (!edited && !switched) return;
      // Staying in a category that has since been made inactive is fine; being put into one is not.
      if (changes.categoryId) await this.assertCanHold(tx, schoolId, fields.categoryId!);
      if (changes.name) await this.assertItemNameFree(tx, schoolId, fields.name!, id);
      const saved = await tx.procurementItem.update({
        where: { id },
        data: {
          ...Object.fromEntries(Object.entries(changes).map(([key, { to }]) => [key, to])),
          ...(changes.name && { nameKey: nameKeyOf(fields.name!) }),
          ...(switched && { status }),
          updatedByUserId: actorUserId,
        },
      });
      if (edited) await this.record(tx, schoolId, actorUserId, 'item_updated', { itemId: id }, saved.name, { changes });
      if (switched) await this.record(tx, schoolId, actorUserId, status === 'ACTIVE' ? 'item_activated' : 'item_deactivated', { itemId: id }, saved.name);
    });
    return this.item(schoolId, id);
  }

  async removeItem(schoolId: string, actorUserId: string, id: string) {
    const image = await this.config.write(schoolId, async (tx) => {
      const item = await tx.procurementItem.findFirst({ where: { id, schoolId }, include: { _count: { select: { lines: true } } } });
      if (!item) throw notFound('Item');
      if (item._count.lines > 0) throw conflict('ITEM_IN_USE', 'Procurement requests refer to this item. Make it inactive instead; the history is kept.');
      await tx.procurementItem.delete({ where: { id } });
      await this.record(tx, schoolId, actorUserId, 'item_deleted', { itemId: id }, item.name);
      return item.imageStorageKey;
    });
    if (image) await this.discard(image);
    return { deleted: true };
  }

  // --- Picture ------------------------------------------------------------

  /** Best effort: an object no row refers to is unreachable. */
  private async discard(key: string) {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(`Could not remove an unused object: ${(error as Error).message}`);
    }
  }

  /** The new object is stored first and the old removed only after the change is committed. */
  async setImage(schoolId: string, actorUserId: string, id: string, bytes: unknown, contentType: string | undefined) {
    if (!contentType || !IMAGE_TYPES.includes(contentType) || !Buffer.isBuffer(bytes)) throw new UnsupportedMediaTypeException('Upload a PNG or JPEG image');
    if (bytes.length === 0 || bytes.length > ITEM_IMAGE_MAX_BYTES) throw new PayloadTooLargeException('The image must be at most 1 MiB');
    if (!matchesSignature(contentType, bytes)) throw new UnsupportedMediaTypeException('The file is not a valid PNG or JPEG image');
    if (!(await this.prisma.procurementItem.findFirst({ where: { id, schoolId }, select: { id: true } }))) throw notFound('Item');

    const key = `schools/${schoolId}/procurement/items/${id}/image/${randomUUID()}`;
    try {
      await this.storage.put(key, bytes, { contentType });
    } catch (error) {
      this.logger.error(`Could not store an item image: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    let previous: string | null = null;
    try {
      await this.config.write(schoolId, async (tx) => {
        const item = await tx.procurementItem.findFirst({ where: { id, schoolId } });
        if (!item) throw notFound('Item');
        previous = item.imageStorageKey;
        await tx.procurementItem.update({
          where: { id },
          data: {
            imageStorageKey: key, imageContentType: contentType, imageSizeBytes: bytes.length,
            imageSha256: createHash('sha256').update(bytes).digest('hex'), imageUpdatedAt: new Date(), updatedByUserId: actorUserId,
          },
        });
        await this.record(tx, schoolId, actorUserId, previous ? 'item_image_replaced' : 'item_image_added', { itemId: id }, item.name);
      });
    } catch (error) {
      await this.discard(key);
      throw error;
    }
    if (previous) await this.discard(previous);
    return this.item(schoolId, id);
  }

  async removeImage(schoolId: string, actorUserId: string, id: string) {
    const previous = await this.config.write(schoolId, async (tx) => {
      const item = await tx.procurementItem.findFirst({ where: { id, schoolId } });
      if (!item) throw notFound('Item');
      if (!item.imageStorageKey) throw notFound('Image');
      await tx.procurementItem.update({ where: { id }, data: { ...NO_IMAGE, updatedByUserId: actorUserId } });
      await this.record(tx, schoolId, actorUserId, 'item_image_removed', { itemId: id }, item.name);
      return item.imageStorageKey;
    });
    await this.discard(previous);
    return this.item(schoolId, id);
  }

  /** The bytes, checked against what was recorded when they were stored. */
  async image(schoolId: string, id: string) {
    const item = await this.prisma.procurementItem.findFirst({ where: { id, schoolId }, select: { imageStorageKey: true, imageContentType: true, imageSizeBytes: true, imageSha256: true } });
    if (!item?.imageStorageKey || !item.imageContentType) throw notFound('Image');
    let data: Buffer;
    try {
      data = await this.storage.get(item.imageStorageKey);
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) throw notFound('Image');
      this.logger.error(`Could not read an item image: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    if (data.length !== item.imageSizeBytes || createHash('sha256').update(data).digest('hex') !== item.imageSha256) {
      throw conflict('IMAGE_CORRUPT', 'The image cannot be shown');
    }
    return { data, contentType: item.imageContentType, version: item.imageSha256!.slice(0, 16) };
  }
}
