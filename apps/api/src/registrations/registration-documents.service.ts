import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  DocumentStorage,
  StorageObjectNotFoundError,
  StorageUnavailableError,
} from '../storage/document-storage.js';
import { DOCUMENT_LIMITS, type DocumentType } from './registration-catalogue.js';
import { type Actor, RegistrationsService } from './registrations.service.js';

/** Removes path parts and control characters from a name the client chose. */
export function safeFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>:|?*]/g, '').trim().slice(0, 120);
  return cleaned || 'document';
}

/** True when the bytes begin the way the declared content type requires. */
export function matchesSignature(contentType: string, bytes: Buffer) {
  const signature = DOCUMENT_LIMITS.signatures[contentType];
  return !!signature && signature.every((byte, i) => bytes[i] === byte);
}

const unavailable = () =>
  new ServiceUnavailableException({
    statusCode: 503,
    code: 'STORAGE_UNAVAILABLE',
    message: 'Document storage is unavailable. Try again shortly.',
  });

/**
 * Registration documents. Metadata, ownership and review state are in
 * PostgreSQL; the contents are in object storage behind `DocumentStorage`,
 * and are only read or written here, after permission checks. Nothing hands
 * out a link to storage: downloads are streamed by the API. Uploaded files are
 * never executed or rendered: they are served as downloads with the validated
 * content type.
 *
 * An upload writes the object first and the row second, so a row never points
 * at nothing. If the row cannot be written, the object is deleted again; an
 * object left behind by a crash between the two steps is unreachable (no row
 * refers to its random key) and can be swept up later.
 */
@Injectable()
export class RegistrationDocumentsService {
  private readonly logger = new Logger(RegistrationDocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly registrations: RegistrationsService,
    private readonly storage: DocumentStorage,
  ) {}

  async list(registrationId: string, actor: Actor) {
    const registration = await this.registrations.load(registrationId, actor);
    return registration.documents
      // A registrant sees what they have not removed; the platform sees everything.
      .filter((d) => actor.scope === 'platform' || !d.removedAt);
  }

  async upload(
    registrationId: string,
    actor: Actor,
    input: { type: DocumentType; fileName: string; contentType: string | undefined; bytes: unknown },
  ) {
    const { contentType } = input;
    if (!contentType || !(contentType in DOCUMENT_LIMITS.signatures)) {
      throw new UnsupportedMediaTypeException('Upload a PDF, PNG or JPEG file');
    }
    if (!Buffer.isBuffer(input.bytes) || input.bytes.length === 0) {
      throw new BadRequestException('The file is empty');
    }
    const bytes = input.bytes;
    if (bytes.length > DOCUMENT_LIMITS.maxBytes) {
      throw new PayloadTooLargeException(`Files may be at most ${DOCUMENT_LIMITS.maxBytes / 1024 / 1024} MiB`);
    }
    if (!matchesSignature(contentType, bytes)) {
      throw new UnsupportedMediaTypeException('The file does not match its declared type');
    }

    // Who may upload is decided before anything reaches storage.
    const before = await this.registrations.load(registrationId, actor);
    this.registrations.assertEditable(before.status, actor);

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const storageKey = `registrations/${registrationId}/${randomUUID()}`;
    try {
      await this.storage.put(storageKey, bytes, { contentType });
    } catch (error) {
      this.logger.error(`Storing a document failed: ${(error as Error).message}`);
      throw unavailable();
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const registration = await this.registrations.load(registrationId, actor, tx);
        this.registrations.assertEditable(registration.status, actor);

        const active = registration.documents.filter((d) => !d.removedAt).length;
        if (active >= DOCUMENT_LIMITS.maxPerRegistration) {
          throw new ConflictException({ statusCode: 409, code: 'TOO_MANY_DOCUMENTS', message: 'Remove a document before adding another' });
        }

        const fileName = safeFileName(input.fileName);
        const document = await tx.registrationDocument.create({
          data: {
            registrationId,
            type: input.type,
            fileName,
            contentType,
            sizeBytes: bytes.length,
            sha256,
            storageKey,
            uploadedByUserId: actor.userId,
          },
          omit: { storageKey: true },
        });
        await this.audit.record(
          {
            type: 'DOCUMENT_UPLOADED',
            actorUserId: actor.userId,
            registrationId,
            metadata: { documentId: document.id, documentType: input.type, fileName, sizeBytes: bytes.length, sha256 },
          },
          tx,
        );
        return document;
      });
    } catch (error) {
      await this.discard(storageKey);
      throw error;
    }
  }

  /** Best effort: removes an object that no row will ever refer to. */
  private async discard(storageKey: string) {
    try {
      await this.storage.delete(storageKey);
    } catch (error) {
      this.logger.error(`Could not remove unreferenced object ${storageKey}: ${(error as Error).message}`);
    }
  }

  /**
   * The stored file, for download, after the same permission checks as any
   * other read. The bytes are compared with the recorded digest, so an object
   * that was altered or truncated in storage is never served.
   */
  async content(registrationId: string, documentId: string, actor: Actor) {
    await this.registrations.load(registrationId, actor);
    const document = await this.prisma.registrationDocument.findFirst({
      where: { id: documentId, registrationId, ...(actor.scope === 'registrant' ? { removedAt: null } : {}) },
      select: { storageKey: true, fileName: true, contentType: true, sizeBytes: true, sha256: true },
    });
    if (!document) throw new NotFoundException('Document not found');

    let data: Buffer;
    try {
      data = await this.storage.get(document.storageKey);
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) {
        this.logger.error(`Document ${documentId} has no stored object (${document.storageKey})`);
        throw new NotFoundException({
          statusCode: 404,
          code: 'DOCUMENT_CONTENT_MISSING',
          message: 'The file for this document could not be found. Ask for it to be uploaded again.',
        });
      }
      if (error instanceof StorageUnavailableError) {
        this.logger.error(`Reading document ${documentId} failed: ${error.message}`);
        throw unavailable();
      }
      throw error;
    }

    if (data.length !== document.sizeBytes || createHash('sha256').update(data).digest('hex') !== document.sha256) {
      this.logger.error(`Document ${documentId} does not match its recorded digest`);
      throw new InternalServerErrorException({
        statusCode: 500,
        code: 'DOCUMENT_CONTENT_CORRUPT',
        message: 'The stored file failed an integrity check and was not served.',
      });
    }
    await this.audit.record({ type: 'DOCUMENT_DOWNLOADED', actorUserId: actor.userId, registrationId, metadata: { kind: 'registration', documentId } });
    return { data, fileName: document.fileName, contentType: document.contentType, sizeBytes: document.sizeBytes };
  }

  /** Withdraws a document. The row and its stored object are kept. */
  async remove(registrationId: string, documentId: string, actor: Actor) {
    await this.prisma.$transaction(async (tx) => {
      const registration = await this.registrations.load(registrationId, actor, tx);
      this.registrations.assertEditable(registration.status, actor);

      const { count } = await tx.registrationDocument.updateMany({
        where: { id: documentId, registrationId, removedAt: null },
        data: { removedAt: new Date() },
      });
      if (count !== 1) throw new NotFoundException('Document not found');
      await this.audit.record(
        { type: 'DOCUMENT_REMOVED', actorUserId: actor.userId, registrationId, metadata: { documentId } },
        tx,
      );
    });
  }

  /** A platform reviewer accepts or rejects a document, while the registration is in review. */
  async review(
    registrationId: string,
    documentId: string,
    reviewerUserId: string,
    decision: { status: 'ACCEPTED' | 'REJECTED'; note?: string },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const registration = await tx.schoolRegistration.findUnique({
        where: { id: registrationId },
        select: { status: true },
      });
      if (!registration) throw new NotFoundException('Registration not found');
      if (registration.status !== 'IN_REVIEW') {
        throw new ConflictException({ statusCode: 409, code: 'NOT_IN_REVIEW', message: 'Start the review before reviewing documents' });
      }

      const { count } = await tx.registrationDocument.updateMany({
        where: { id: documentId, registrationId, removedAt: null },
        data: {
          reviewStatus: decision.status,
          reviewedByUserId: reviewerUserId,
          reviewedAt: new Date(),
          reviewNote: decision.note ?? null,
        },
      });
      if (count !== 1) throw new NotFoundException('Document not found');
      await this.audit.record(
        {
          type: 'DOCUMENT_REVIEWED',
          actorUserId: reviewerUserId,
          registrationId,
          metadata: { documentId, status: decision.status, ...(decision.note ? { note: decision.note } : {}) },
        },
        tx,
      );
    });
  }
}
