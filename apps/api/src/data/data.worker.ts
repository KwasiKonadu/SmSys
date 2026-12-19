import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { ExportService } from './export/export.service.js';
import { ImportProcessor } from './import/import.processor.js';

const PURGE_EVERY_MS = 3_600_000;
/** Steps per round, so one large import does not hold up exports for long. */
const STEPS = 20;

/** The background loop. Several API processes may run it: every step locks the job it takes. */
@Injectable()
export class DataWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Data');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private purgedAt = 0;

  constructor(
    private readonly imports: ImportProcessor,
    private readonly exports: ExportService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap() {
    const interval = this.config.get('DATA_WORKER_INTERVAL_MS', { infer: true });
    if (!interval) return;
    this.timer = setInterval(() => {
      this.running ??= this.tick()
        .catch((error: Error) => this.logger.warn(`The data worker could not run (${error.name})`))
        .finally(() => (this.running = undefined));
    }, interval);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  async tick() {
    for (let i = 0; i < STEPS; i++) {
      const imported = await this.imports.next();
      const exported = await this.exports.next();
      if (!imported && !exported) break;
    }
    if (Date.now() - this.purgedAt > PURGE_EVERY_MS) {
      this.purgedAt = Date.now();
      await this.imports.purge();
      await this.exports.purge();
    }
  }
}
