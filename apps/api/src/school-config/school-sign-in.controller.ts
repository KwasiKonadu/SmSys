import { Controller, Get, NotFoundException, Param, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../access/access.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isUsableSlug } from '../schools/slug.js';
import { SchoolSettingsService } from './school-settings.service.js';

/**
 * What a school's sign-in page shows before anyone signs in: its name and branding, and nothing else.
 * Anyone who knows or guesses the address can read these.
 */
@Controller('public/schools/:slug')
export class SchoolSignInController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SchoolSettingsService,
  ) {}

  private async find(slug: string) {
    const school = isUsableSlug(slug)
      ? await this.prisma.school.findUnique({ where: { slug }, select: { id: true, slug: true, name: true, profile: { select: { shortName: true, primaryColor: true, logoSha256: true } } } })
      : null;
    if (!school) throw new NotFoundException('School not found');
    return school;
  }

  @Public()
  @Get()
  async view(@Param('slug') slug: string) {
    const { id: _id, profile, ...school } = await this.find(slug);
    return { ...school, shortName: profile?.shortName ?? null, primaryColor: profile?.primaryColor ?? null, logoVersion: profile?.logoSha256?.slice(0, 16) ?? null };
  }

  @Public()
  @Get('logo')
  async logo(@Param('slug') slug: string, @Res({ passthrough: true }) response: Response) {
    const logo = await this.settings.logo((await this.find(slug)).id);
    response.setHeader('Cache-Control', 'public, max-age=300');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(logo.data, { type: logo.contentType });
  }
}
