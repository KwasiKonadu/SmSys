import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../access/access.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DocumentStorage } from '../storage/document-storage.js';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: DocumentStorage,
  ) {}

  /** Liveness: the process is running. Does not depend on the database. */
  @Public()
  @Get()
  check() {
    return { status: 'ok' };
  }

  /** Readiness: the API can serve requests that need the database and document storage. */
  @Public()
  @Get('ready')
  async ready() {
    const database = await this.prisma.isReachable();
    const storage = await this.storage.check().then(
      () => true,
      () => false,
    );
    const checks = { database: database ? 'up' : 'down', storage: storage ? 'up' : 'down' };
    if (!database || !storage) {
      throw new ServiceUnavailableException({ status: 'error', checks });
    }
    return { status: 'ok', checks };
  }
}
