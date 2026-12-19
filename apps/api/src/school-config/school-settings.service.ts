import {
  Injectable,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { SchoolProfile } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { matchesSignature } from '../registrations/registration-documents.service.js';
import { DocumentStorage, StorageObjectNotFoundError } from '../storage/document-storage.js';
import { assertFresh, changesOf, conflict, notFound, SchoolConfigService } from './config-support.js';
import type { SettingsInput } from './config-schemas.js';
import { missingProfileFields } from './profile-rules.js';
import { DATE_FORMATS } from './regional.js';

export const LOGO_MAX_BYTES = 1024 * 1024;
const LOGO_TYPES = ['image/png', 'image/jpeg'];

const SETTING_FIELDS = [
  'shortName', 'motto', 'officialEmail', 'officialPhone', 'website', 'countryCode', 'region', 'district', 'town',
  'addressLine', 'digitalAddress', 'timeZone', 'currencyCode', 'locale', 'dateFormat', 'weekStartsOn', 'workingDays',
  'usesAcademicPeriods', 'allowOverlappingYears', 'yearNaming', 'primaryColor',
] as const;

/**
 * The school's own settings and branding. The registered name, status and
 * identifiers belong to the platform (`School` and the registration) and are
 * returned for reference but cannot be changed here: the request schema is
 * strict, so a request that names them is refused.
 */
@Injectable()
export class SchoolSettingsService {
  private readonly logger = new Logger(SchoolSettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SchoolConfigService,
    private readonly storage: DocumentStorage,
  ) {}

  async view(schoolId: string) {
    await this.prisma.$transaction((tx) => this.config.ensureProfile(tx, schoolId));
    const school = await this.prisma.school.findUnique({
      where: { id: schoolId },
      select: {
        id: true,
        name: true,
        status: true,
        profile: true,
        registration: { select: { schoolType: true, ownershipType: true } },
      },
    });
    if (!school?.profile) throw notFound('School');
    return this.present(school);
  }

  private present(school: {
    id: string;
    name: string;
    status: string;
    profile: SchoolProfile | null;
    registration: { schoolType: string | null; ownershipType: string | null } | null;
  }) {
    const profile = school.profile!;
    const missing = missingProfileFields(profile);
    const { logoStorageKey: _key, logoSha256: _sha, confirmedByUserId: _by, ...visible } = profile;
    return {
      /** Managed by the platform: shown, never editable by the school. */
      platform: {
        registeredName: school.name,
        status: school.status,
        schoolType: school.registration?.schoolType ?? null,
        ownershipType: school.registration?.ownershipType ?? null,
      },
      profile: {
        ...visible,
        logo: profile.logoStorageKey
          ? { contentType: profile.logoContentType, sizeBytes: profile.logoSizeBytes, updatedAt: profile.logoUpdatedAt }
          : null,
      },
      missing,
      complete: missing.length === 0 && profile.confirmedAt !== null,
      options: { dateFormats: DATE_FORMATS },
    };
  }

  /** Saving settings that leave nothing required missing confirms the profile. */
  async update(schoolId: string, actorUserId: string, input: SettingsInput) {
    const { expectedUpdatedAt, ...changes } = input;
    await this.config.write(schoolId, async (tx) => {
      const before = await tx.schoolProfile.findUniqueOrThrow({ where: { schoolId } });
      assertFresh(before.updatedAt, expectedUpdatedAt);
      const next = { ...before, ...changes } as SchoolProfile;
      const confirm = before.confirmedAt === null && missingProfileFields(next).length === 0;
      const data = {
        ...changes,
        ...(confirm ? { confirmedAt: new Date(), confirmedByUserId: actorUserId } : {}),
      };
      await tx.schoolProfile.update({ where: { schoolId }, data });

      const diff = changesOf(
        before as unknown as Record<string, unknown>,
        Object.fromEntries(SETTING_FIELDS.filter((f) => f in changes).map((f) => [f, (changes as Record<string, unknown>)[f]])),
      );
      if (Object.keys(diff).length > 0 || confirm) {
        await this.config.record(tx, 'SCHOOL_PROFILE_UPDATED', schoolId, actorUserId, {
          action: confirm ? 'confirmed' : 'updated',
          changes: diff,
        });
      }
    });
    return this.view(schoolId);
  }

  // --- Logo ---------------------------------------------------------------

  async setLogo(schoolId: string, actorUserId: string, bytes: unknown, contentType: string | undefined) {
    if (!contentType || !LOGO_TYPES.includes(contentType) || !Buffer.isBuffer(bytes)) {
      throw new UnsupportedMediaTypeException('Upload a PNG or JPEG image');
    }
    if (bytes.length === 0 || bytes.length > LOGO_MAX_BYTES) {
      throw new PayloadTooLargeException('The logo must be an image of at most 1 MiB');
    }
    if (!matchesSignature(contentType, bytes)) {
      throw new UnsupportedMediaTypeException('The file is not a valid PNG or JPEG image');
    }

    const key = `schools/${schoolId}/logo/${randomUUID()}`;
    try {
      await this.storage.put(key, bytes, { contentType });
    } catch (error) {
      this.logger.error(`Could not store a logo: ${(error as Error).message}`);
      throw this.unavailable();
    }

    let previous: string | null = null;
    try {
      await this.config.write(schoolId, async (tx) => {
        previous = (await tx.schoolProfile.findUniqueOrThrow({ where: { schoolId }, select: { logoStorageKey: true } })).logoStorageKey;
        await tx.schoolProfile.update({
          where: { schoolId },
          data: {
            logoStorageKey: key,
            logoContentType: contentType,
            logoSizeBytes: bytes.length,
            logoSha256: createHash('sha256').update(bytes).digest('hex'),
            logoUpdatedAt: new Date(),
          },
        });
        await this.config.record(tx, 'SCHOOL_PROFILE_UPDATED', schoolId, actorUserId, {
          action: previous ? 'logo_replaced' : 'logo_added',
          contentType,
          sizeBytes: bytes.length,
        });
      });
    } catch (error) {
      await this.discard(key);
      throw error;
    }
    if (previous) await this.discard(previous);
    return this.view(schoolId);
  }

  async removeLogo(schoolId: string, actorUserId: string) {
    let previous: string | null = null;
    await this.config.write(schoolId, async (tx) => {
      previous = (await tx.schoolProfile.findUniqueOrThrow({ where: { schoolId }, select: { logoStorageKey: true } })).logoStorageKey;
      if (!previous) throw notFound('Logo');
      await tx.schoolProfile.update({
        where: { schoolId },
        data: { logoStorageKey: null, logoContentType: null, logoSizeBytes: null, logoSha256: null, logoUpdatedAt: null },
      });
      await this.config.record(tx, 'SCHOOL_PROFILE_UPDATED', schoolId, actorUserId, { action: 'logo_removed' });
    });
    if (previous) await this.discard(previous);
    return this.view(schoolId);
  }

  /** The logo's bytes, checked against what was recorded when it was stored. */
  async logo(schoolId: string) {
    const profile = await this.prisma.schoolProfile.findUnique({ where: { schoolId } });
    if (!profile?.logoStorageKey || !profile.logoContentType) throw notFound('Logo');
    let data: Buffer;
    try {
      data = await this.storage.get(profile.logoStorageKey);
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) throw notFound('Logo');
      this.logger.error(`Could not read a logo: ${(error as Error).message}`);
      throw this.unavailable();
    }
    if (data.length !== profile.logoSizeBytes || createHash('sha256').update(data).digest('hex') !== profile.logoSha256) {
      this.logger.error(`Logo of school ${schoolId} does not match its record`);
      throw conflict('LOGO_CORRUPT', 'The logo cannot be shown');
    }
    return { data, contentType: profile.logoContentType, version: profile.logoSha256!.slice(0, 16) };
  }

  private unavailable() {
    return new ServiceUnavailableException({
      statusCode: 503,
      code: 'STORAGE_UNAVAILABLE',
      message: 'File storage is unavailable. Try again shortly.',
    });
  }

  /** Best effort: an object that cannot be removed is unreachable, since nothing refers to it. */
  private async discard(key: string) {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(`Could not remove an unused object: ${(error as Error).message}`);
    }
  }
}
