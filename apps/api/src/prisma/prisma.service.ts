import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../config/env.validation.js';
import { PrismaClient } from '../generated/prisma/client.js';

const CONNECT_TIMEOUT_MS = 5000;
const READINESS_TIMEOUT_MS = 2000;

export class PrivilegedRoleError extends Error {
  constructor() {
    super('DATABASE_URL: this role can change the schema or manage roles. Connect with the runtime role.');
  }
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL', { infer: true }),
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      }),
    });
  }

  async onModuleInit() {
    // An unreachable database must not stop the API from starting: liveness
    // stays up and readiness reports the problem until the database returns.
    try {
      await this.$connect();
      await this.refusePrivilegedRole();
    } catch (error) {
      if (error instanceof PrivilegedRoleError) throw error;
      this.logger.warn('Could not connect to the database at startup');
    }
  }

  /**
   * The role's name is checked with the configuration; this checks what it can actually do, so a renamed or
   * over-granted role does not slip through.
   */
  private async refusePrivilegedRole() {
    const [role] = await this.$queryRaw<{ privileged: boolean }[]>`
      SELECT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls
              OR has_schema_privilege(current_user, 'public', 'CREATE')
              OR has_database_privilege(current_user, current_database(), 'CREATE')) AS privileged
      FROM pg_roles r WHERE r.rolname = current_user`;
    if (role?.privileged) throw new PrivilegedRoleError();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }

  /** Whether the database answers a trivial query in time. */
  async isReachable(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('timeout')),
        READINESS_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([this.$queryRaw`SELECT 1`, timeout]);
      return true;
    } catch {
      // The error is deliberately not logged or returned: it can contain
      // connection details.
      this.logger.warn('Database readiness check failed');
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
