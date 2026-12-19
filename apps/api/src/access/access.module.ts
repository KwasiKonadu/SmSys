import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AccessController } from './access.controller.js';
import { AccessQueries } from './access.queries.js';
import { AuthorizationService } from './authorization.service.js';
import './permissions/index.js';

@Module({
  imports: [PrismaModule],
  controllers: [AccessController],
  providers: [AuthorizationService, AccessQueries],
  exports: [AuthorizationService],
})
export class AccessModule {}
