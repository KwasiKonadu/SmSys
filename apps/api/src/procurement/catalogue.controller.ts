import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { ProcurementPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { categoryQuery, categorySchema, categoryUpdateSchema, idParams, itemQuery, itemSchema, itemUpdateSchema } from './catalogue-schemas.js';
import { CatalogueService } from './catalogue.service.js';

type Id = { id: string };

@Controller('schools/:schoolId/procurement')
export class CatalogueController {
  constructor(private readonly catalogue: CatalogueService) {}

  @RequireSchoolPermission(P.CATALOGUE_READ)
  @Get('categories')
  categories(@CurrentSchool() school: SchoolContext, @Query({ schema: categoryQuery }) query: z.infer<typeof categoryQuery>) {
    return this.catalogue.categories(school.schoolId, query);
  }

  @RequireSchoolPermission(P.CATALOGUE_MANAGE)
  @Post('categories')
  createCategory(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: categorySchema }) body: z.infer<typeof categorySchema>) {
    return this.catalogue.createCategory(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CATALOGUE_MANAGE)
  @Patch('categories/:id')
  updateCategory(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: categoryUpdateSchema }) body: z.infer<typeof categoryUpdateSchema>) {
    return this.catalogue.updateCategory(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.CATALOGUE_MANAGE)
  @Delete('categories/:id')
  removeCategory(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.catalogue.removeCategory(school.schoolId, auth.user.id, id);
  }

  @RequireSchoolPermission(P.CATALOGUE_READ)
  @Get('units')
  units(@CurrentSchool() school: SchoolContext) {
    return this.catalogue.units(school.schoolId);
  }

  @RequireSchoolPermission(P.CATALOGUE_READ)
  @Get('items')
  items(@CurrentSchool() school: SchoolContext, @Query({ schema: itemQuery }) query: z.infer<typeof itemQuery>) {
    return this.catalogue.items(school.schoolId, query);
  }

  @RequireSchoolPermission(P.CATALOGUE_MANAGE)
  @Post('items')
  createItem(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: itemSchema }) body: z.infer<typeof itemSchema>) {
    return this.catalogue.createItem(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CATALOGUE_READ)
  @Get('items/:id')
  item(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id) {
    return this.catalogue.item(school.schoolId, id);
  }

  @RequireSchoolPermission(P.CATALOGUE_MANAGE)
  @Patch('items/:id')
  updateItem(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: itemUpdateSchema }) body: z.infer<typeof itemUpdateSchema>) {
    return this.catalogue.updateItem(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.CATALOGUE_MANAGE)
  @Delete('items/:id')
  removeItem(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.catalogue.removeItem(school.schoolId, auth.user.id, id);
  }

  @RequireSchoolPermission(P.CATALOGUE_READ)
  @Get('items/:id/image')
  async image(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id, @Res({ passthrough: true }) response: Response) {
    const image = await this.catalogue.image(school.schoolId, id);
    response.setHeader('ETag', `"${image.version}"`);
    return new StreamableFile(image.data, { type: image.contentType, disposition: 'inline', length: image.data.length });
  }

  @RequireSchoolPermission(P.CATALOGUE_MANAGE)
  @Put('items/:id/image')
  setImage(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Req() request: Request) {
    const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
    return this.catalogue.setImage(school.schoolId, auth.user.id, id, request.body, contentType);
  }

  @RequireSchoolPermission(P.CATALOGUE_MANAGE)
  @Delete('items/:id/image')
  removeImage(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.catalogue.removeImage(school.schoolId, auth.user.id, id);
  }
}
