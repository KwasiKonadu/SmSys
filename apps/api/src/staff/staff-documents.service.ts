import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { DOCUMENT_LIMITS } from '../registrations/registration-catalogue.js';
import { matchesSignature, safeFileName } from '../registrations/registration-documents.service.js';
import { assertFresh, changesOf, conflict, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { StorageObjectNotFoundError } from '../storage/document-storage.js';
import { fullName, StaffSupport, storageUnavailable } from './staff-support.js';
import { schoolDate } from '../school-config/business-date.js';

const MAX_PER_STAFF = 50;

const view = (today: Date) => (d: {
  id: string; category: string; title: string; fileName: string; contentType: string; sizeBytes: number;
  issuedOn: Date | null; expiresOn: Date | null; uploadedAt: Date; updatedAt: Date; removedAt: Date | null;
  uploadedBy?: { fullName: string } | null;
}) => ({
  id: d.id,
  category: d.category,
  title: d.title,
  fileName: d.fileName,
  contentType: d.contentType,
  sizeBytes: d.sizeBytes,
  issuedOn: d.issuedOn ? isoDate(d.issuedOn) : null,
  expiresOn: d.expiresOn ? isoDate(d.expiresOn) : null,
  /** Computed when read, by the school's date; documents with no expiry never expire. */
  expired: d.expiresOn ? d.expiresOn < today : false,
  uploadedAt: d.uploadedAt,
  updatedAt: d.updatedAt,
  removedAt: d.removedAt,
});

/**
 * Staff documents: certificates, identification, employment papers and the
 * like, in the school's private object storage. The row (metadata, who and
 * when) is in PostgreSQL; the bytes are only read here, after permission
 * checks, and verified against the recorded digest. Removal is soft: the row
 * and object stay for the record, and the file is no longer offered. No
 * links to storage are ever handed out.
 */
@Injectable()
export class StaffDocumentsService {
  constructor(private readonly s: StaffSupport) {}

  async list(schoolId: string, staffId: string, includeRemoved: boolean) {
    if (!(await this.s.prisma.staff.findFirst({ where: { id: staffId, schoolId }, select: { id: true } }))) throw notFound('Staff member');
    const rows = await this.s.prisma.staffDocument.findMany({
      where: { schoolId, staffId, ...(includeRemoved ? {} : { removedAt: null }) },
      orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(view(await schoolDate(this.s.prisma, schoolId)));
  }

  async upload(
    schoolId: string,
    actorUserId: string,
    staffId: string,
    input: { category: string; title: string; fileName: string; issuedOn?: string; expiresOn?: string; contentType: string | undefined; bytes: unknown },
  ) {
    const { contentType } = input;
    if (!contentType || !(contentType in DOCUMENT_LIMITS.signatures)) throw new UnsupportedMediaTypeException('Upload a PDF, PNG or JPEG file');
    if (!Buffer.isBuffer(input.bytes) || input.bytes.length === 0) throw new BadRequestException('The file is empty');
    const bytes = input.bytes;
    if (bytes.length > DOCUMENT_LIMITS.maxBytes) throw new PayloadTooLargeException(`Files may be at most ${DOCUMENT_LIMITS.maxBytes / 1024 / 1024} MiB`);
    if (!matchesSignature(contentType, bytes)) throw new UnsupportedMediaTypeException('The file does not match its declared type');
    if (input.issuedOn && input.expiresOn && input.expiresOn < input.issuedOn) throw invalid('expiresOn', 'The expiry date cannot be before the issue date');
    if (!(await this.s.prisma.staff.findFirst({ where: { id: staffId, schoolId }, select: { id: true } }))) throw notFound('Staff member');

    const key = `schools/${schoolId}/staff/${staffId}/documents/${randomUUID()}`;
    try {
      await this.s.storage.put(key, bytes, { contentType });
    } catch (error) {
      this.s.logger.error(`Storing a staff document failed: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    try {
      const row = await this.s.write(schoolId, async (tx) => {
        const staff = await tx.staff.findFirst({ where: { id: staffId, schoolId } });
        if (!staff) throw notFound('Staff member');
        if ((await tx.staffDocument.count({ where: { staffId, removedAt: null } })) >= MAX_PER_STAFF) {
          throw conflict('TOO_MANY_DOCUMENTS', 'Remove a document before adding another');
        }
        const document = await tx.staffDocument.create({
          data: {
            schoolId, staffId, category: input.category, title: input.title, fileName: safeFileName(input.fileName), contentType,
            sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), storageKey: key, uploadedByUserId: actorUserId,
            issuedOn: input.issuedOn ? toDate(input.issuedOn) : null, expiresOn: input.expiresOn ? toDate(input.expiresOn) : null,
          },
        });
        await this.s.record(tx, 'STAFF_DOCUMENT_CHANGED', schoolId, actorUserId, {
          action: 'uploaded', documentId: document.id, staffId, name: fullName(staff), category: document.category, title: document.title, sizeBytes: bytes.length, sha256: document.sha256,
        });
        return document;
      });
      return view(await schoolDate(this.s.prisma, schoolId))(row);
    } catch (error) {
      await this.s.discard(key);
      throw error;
    }
  }

  async update(
    schoolId: string,
    actorUserId: string,
    staffId: string,
    documentId: string,
    input: { category?: string; title?: string; issuedOn?: string | null; expiresOn?: string | null; expectedUpdatedAt?: string },
  ) {
    const { expectedUpdatedAt, ...changes } = input;
    const row = await this.s.write(schoolId, async (tx) => {
      const before = await tx.staffDocument.findFirst({ where: { id: documentId, schoolId, staffId } });
      if (!before) throw notFound('Document');
      if (before.removedAt) throw conflict('DOCUMENT_REMOVED', 'This document has been removed');
      assertFresh(before.updatedAt, expectedUpdatedAt);
      const issued = 'issuedOn' in changes ? changes.issuedOn : before.issuedOn && isoDate(before.issuedOn);
      const expires = 'expiresOn' in changes ? changes.expiresOn : before.expiresOn && isoDate(before.expiresOn);
      if (issued && expires && expires < issued) throw invalid('expiresOn', 'The expiry date cannot be before the issue date');
      const diff = changesOf(before as unknown as Record<string, unknown>, changes as Record<string, unknown>);
      if (Object.keys(diff).length === 0) return before;
      const saved = await tx.staffDocument.update({
        where: { id: documentId },
        data: {
          ...(changes.category !== undefined && { category: changes.category }),
          ...(changes.title !== undefined && { title: changes.title }),
          ...('issuedOn' in changes && { issuedOn: changes.issuedOn ? toDate(changes.issuedOn) : null }),
          ...('expiresOn' in changes && { expiresOn: changes.expiresOn ? toDate(changes.expiresOn) : null }),
        },
      });
      await this.s.record(tx, 'STAFF_DOCUMENT_CHANGED', schoolId, actorUserId, { action: 'updated', documentId, staffId, title: saved.title, changes: diff });
      return saved;
    });
    return view(await schoolDate(this.s.prisma, schoolId))(row);
  }

  async remove(schoolId: string, actorUserId: string, staffId: string, documentId: string) {
    await this.s.write(schoolId, async (tx) => {
      const document = await tx.staffDocument.findFirst({ where: { id: documentId, schoolId, staffId } });
      if (!document || document.removedAt) throw notFound('Document');
      await tx.staffDocument.update({ where: { id: documentId }, data: { removedAt: new Date(), removedByUserId: actorUserId } });
      await this.s.record(tx, 'STAFF_DOCUMENT_CHANGED', schoolId, actorUserId, {
        action: 'removed', documentId, staffId, category: document.category, title: document.title,
      });
    });
    return { removed: true };
  }

  /** The file, after the caller's permission was checked, verified against its recorded digest. */
  async content(schoolId: string, staffId: string, documentId: string, actorUserId: string) {
    const document = await this.s.prisma.staffDocument.findFirst({ where: { id: documentId, schoolId, staffId, removedAt: null } });
    if (!document) throw notFound('Document');
    let data: Buffer;
    try {
      data = await this.s.storage.get(document.storageKey);
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) {
        throw notFound('The file for this document');
      }
      this.s.logger.error(`Reading a staff document failed: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    if (data.length !== document.sizeBytes || createHash('sha256').update(data).digest('hex') !== document.sha256) {
      this.s.logger.error(`Staff document ${documentId} does not match its recorded digest`);
      throw conflict('DOCUMENT_CONTENT_CORRUPT', 'The stored file failed an integrity check and was not served.');
    }
    await this.s.prisma.auditEvent.create({ data: { type: 'DOCUMENT_DOWNLOADED', schoolId, actorUserId, metadata: { kind: 'staff', documentId, staffId } } });
    return { data, fileName: document.fileName, contentType: document.contentType };
  }
}
