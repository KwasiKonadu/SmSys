import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { DOCUMENT_LIMITS } from '../registrations/registration-catalogue.js';
import { matchesSignature, safeFileName } from '../registrations/registration-documents.service.js';
import { assertFresh, changesOf, conflict, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { StorageObjectNotFoundError } from '../storage/document-storage.js';
import { storageUnavailable } from '../staff/staff-support.js';
import { nameOf, StudentSupport } from './student-support.js';
import { schoolDate } from '../school-config/business-date.js';

const MAX_PER_STUDENT = 50;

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
 * Student documents: birth certificates, medical and previous-school records
 * and the like, in the school's private object storage. The row (metadata, who and
 * when) is in PostgreSQL; the bytes are only read here, after permission
 * checks, and verified against the recorded digest. Removal is soft: the row
 * and object stay for the record, and the file is no longer offered. No
 * links to storage are ever handed out.
 */
@Injectable()
export class StudentDocumentsService {
  constructor(private readonly s: StudentSupport) {}

  async list(schoolId: string, studentId: string, includeRemoved: boolean) {
    if (!(await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } }))) throw notFound('Student');
    const rows = await this.s.prisma.studentDocument.findMany({
      where: { schoolId, studentId, ...(includeRemoved ? {} : { removedAt: null }) },
      orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(view(await schoolDate(this.s.prisma, schoolId)));
  }

  async upload(
    schoolId: string,
    actorUserId: string,
    studentId: string,
    input: { category: string; title: string; fileName: string; issuedOn?: string; expiresOn?: string; contentType: string | undefined; bytes: unknown },
  ) {
    const { contentType } = input;
    if (!contentType || !(contentType in DOCUMENT_LIMITS.signatures)) throw new UnsupportedMediaTypeException('Upload a PDF, PNG or JPEG file');
    if (!Buffer.isBuffer(input.bytes) || input.bytes.length === 0) throw new BadRequestException('The file is empty');
    const bytes = input.bytes;
    if (bytes.length > DOCUMENT_LIMITS.maxBytes) throw new PayloadTooLargeException(`Files may be at most ${DOCUMENT_LIMITS.maxBytes / 1024 / 1024} MiB`);
    if (!matchesSignature(contentType, bytes)) throw new UnsupportedMediaTypeException('The file does not match its declared type');
    if (input.issuedOn && input.expiresOn && input.expiresOn < input.issuedOn) throw invalid('expiresOn', 'The expiry date cannot be before the issue date');
    if (!(await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } }))) throw notFound('Student');

    const key = `schools/${schoolId}/students/${studentId}/documents/${randomUUID()}`;
    try {
      await this.s.storage.put(key, bytes, { contentType });
    } catch (error) {
      this.s.logger.error(`Storing a student document failed: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    try {
      const row = await this.s.write(schoolId, async (tx) => {
        const student = await tx.student.findFirst({ where: { id: studentId, schoolId }, include: { person: true } });
        if (!student) throw notFound('Student');
        if ((await tx.studentDocument.count({ where: { studentId, removedAt: null } })) >= MAX_PER_STUDENT) {
          throw conflict('TOO_MANY_DOCUMENTS', 'Remove a document before adding another');
        }
        const document = await tx.studentDocument.create({
          data: {
            schoolId, studentId, category: input.category, title: input.title, fileName: safeFileName(input.fileName), contentType,
            sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), storageKey: key, uploadedByUserId: actorUserId,
            issuedOn: input.issuedOn ? toDate(input.issuedOn) : null, expiresOn: input.expiresOn ? toDate(input.expiresOn) : null,
          },
        });
        await this.s.record(tx, 'STUDENT_DOCUMENT_CHANGED', schoolId, actorUserId, {
          action: 'uploaded', documentId: document.id, studentId, name: nameOf(student.person), category: document.category, title: document.title, sizeBytes: bytes.length, sha256: document.sha256,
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
    studentId: string,
    documentId: string,
    input: { category?: string; title?: string; issuedOn?: string | null; expiresOn?: string | null; expectedUpdatedAt?: string },
  ) {
    const { expectedUpdatedAt, ...changes } = input;
    const row = await this.s.write(schoolId, async (tx) => {
      const before = await tx.studentDocument.findFirst({ where: { id: documentId, schoolId, studentId } });
      if (!before) throw notFound('Document');
      if (before.removedAt) throw conflict('DOCUMENT_REMOVED', 'This document has been removed');
      assertFresh(before.updatedAt, expectedUpdatedAt);
      const issued = 'issuedOn' in changes ? changes.issuedOn : before.issuedOn && isoDate(before.issuedOn);
      const expires = 'expiresOn' in changes ? changes.expiresOn : before.expiresOn && isoDate(before.expiresOn);
      if (issued && expires && expires < issued) throw invalid('expiresOn', 'The expiry date cannot be before the issue date');
      const diff = changesOf(before as unknown as Record<string, unknown>, changes as Record<string, unknown>);
      if (Object.keys(diff).length === 0) return before;
      const saved = await tx.studentDocument.update({
        where: { id: documentId },
        data: {
          ...(changes.category !== undefined && { category: changes.category }),
          ...(changes.title !== undefined && { title: changes.title }),
          ...('issuedOn' in changes && { issuedOn: changes.issuedOn ? toDate(changes.issuedOn) : null }),
          ...('expiresOn' in changes && { expiresOn: changes.expiresOn ? toDate(changes.expiresOn) : null }),
        },
      });
      await this.s.record(tx, 'STUDENT_DOCUMENT_CHANGED', schoolId, actorUserId, { action: 'updated', documentId, studentId, title: saved.title, changes: diff });
      return saved;
    });
    return view(await schoolDate(this.s.prisma, schoolId))(row);
  }

  async remove(schoolId: string, actorUserId: string, studentId: string, documentId: string) {
    await this.s.write(schoolId, async (tx) => {
      const document = await tx.studentDocument.findFirst({ where: { id: documentId, schoolId, studentId } });
      if (!document || document.removedAt) throw notFound('Document');
      await tx.studentDocument.update({ where: { id: documentId }, data: { removedAt: new Date(), removedByUserId: actorUserId } });
      await this.s.record(tx, 'STUDENT_DOCUMENT_CHANGED', schoolId, actorUserId, {
        action: 'removed', documentId, studentId, category: document.category, title: document.title,
      });
    });
    return { removed: true };
  }

  /** The file, after the caller's permission was checked, verified against its recorded digest. */
  async content(schoolId: string, studentId: string, documentId: string, actorUserId: string) {
    const document = await this.s.prisma.studentDocument.findFirst({ where: { id: documentId, schoolId, studentId, removedAt: null } });
    if (!document) throw notFound('Document');
    let data: Buffer;
    try {
      data = await this.s.storage.get(document.storageKey);
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) {
        throw notFound('The file for this document');
      }
      this.s.logger.error(`Reading a student document failed: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    if (data.length !== document.sizeBytes || createHash('sha256').update(data).digest('hex') !== document.sha256) {
      this.s.logger.error(`Student document ${documentId} does not match its recorded digest`);
      throw conflict('DOCUMENT_CONTENT_CORRUPT', 'The stored file failed an integrity check and was not served.');
    }
    await this.s.prisma.auditEvent.create({ data: { type: 'DOCUMENT_DOWNLOADED', schoolId, actorUserId, metadata: { kind: 'student', documentId, studentId } } });
    return { data, fileName: document.fileName, contentType: document.contentType };
  }
}
