import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Authenticated, CurrentAuth } from '../access/access.decorators.js';
import type { AuthContext } from '../common/request.types.js';
import { RegistrationDocumentsService } from './registration-documents.service.js';
import {
  documentParams,
  documentUploadQuery,
  idParams,
  registrationDetailsSchema,
  type RegistrationDetails,
  startRegistrationSchema,
} from './registration-schemas.js';
import { RegistrationQueries } from './registration-queries.service.js';
import { RegistrationsService } from './registrations.service.js';

/** `attachment`, with a name that survives non-ASCII characters. */
export const downloadOf = (file: { data: Buffer; fileName: string; contentType: string }) =>
  new StreamableFile(file.data, {
    type: file.contentType,
    disposition: `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    length: file.data.length,
  });

/**
 * A registrant's own registrations. Access is by ownership: the service only
 * ever finds registrations whose `registrantUserId` is the signed-in user, and
 * answers 404 for anyone else's.
 */
@Controller('registrations')
export class RegistrationsController {
  constructor(
    private readonly registrations: RegistrationsService,
    private readonly documents: RegistrationDocumentsService,
    private readonly queries: RegistrationQueries,
  ) {}

  private actor = (auth: AuthContext) => ({ userId: auth.user.id, scope: 'registrant' as const });

  @Authenticated()
  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body({ schema: startRegistrationSchema }) body: RegistrationDetails) {
    const created = await this.registrations.create(this.actor(auth), body);
    return this.queries.registrantView(created.id, this.actor(auth));
  }

  @Authenticated()
  @Get()
  list(@CurrentAuth() auth: AuthContext) {
    return this.registrations.listMine(auth.user.id);
  }

  @Authenticated()
  @Get(':id')
  get(@CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: { id: string }) {
    return this.queries.registrantView(id, this.actor(auth));
  }

  @Authenticated()
  @Patch(':id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: idParams }) { id }: { id: string },
    @Body({ schema: registrationDetailsSchema }) body: RegistrationDetails,
  ) {
    await this.registrations.update(id, this.actor(auth), body);
    return this.queries.registrantView(id, this.actor(auth));
  }

  @Authenticated()
  @Post(':id/submit')
  @HttpCode(200)
  async submit(@CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: { id: string }) {
    await this.registrations.submit(id, this.actor(auth));
    return this.queries.registrantView(id, this.actor(auth));
  }

  @Authenticated()
  @Post(':id/documents')
  upload(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: idParams }) { id }: { id: string },
    @Query({ schema: documentUploadQuery }) query: { type: keyof typeof import('./registration-catalogue.js').DOCUMENT_TYPES; fileName: string },
    @Req() request: Request,
  ) {
    return this.documents.upload(id, this.actor(auth), {
      type: query.type,
      fileName: query.fileName,
      contentType: request.headers['content-type']?.split(';')[0].trim().toLowerCase(),
      bytes: request.body,
    });
  }

  @Authenticated()
  @Get(':id/documents/:documentId/content')
  async download(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: documentParams }) { id, documentId }: { id: string; documentId: string },
    @Res({ passthrough: true }) _response: Response,
  ) {
    return downloadOf(await this.documents.content(id, documentId, this.actor(auth)));
  }

  @Authenticated()
  @Delete(':id/documents/:documentId')
  @HttpCode(204)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: documentParams }) { id, documentId }: { id: string; documentId: string },
  ) {
    await this.documents.remove(id, documentId, this.actor(auth));
  }
}
