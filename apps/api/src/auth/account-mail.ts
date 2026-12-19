import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Env, parseOrigins } from '../config/env.validation.js';
import { CHANNEL_PROVIDERS, type ChannelProvider } from '../notifications/providers.js';

/**
 * Email about a person's own account: not a school's notification, so it takes no preferences and belongs to no
 * school. It is sent after the request that caused it has been answered and is not retried; the person asks
 * again. Message text can hold a single-use link, so it is never logged.
 */
@Injectable()
export class AccountMail {
  private readonly logger = new Logger(AccountMail.name);
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    @Inject(CHANNEL_PROVIDERS) private readonly providers: ChannelProvider[],
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get email() {
    return this.providers.find((p) => p.channel === 'EMAIL');
  }

  /** Whether email can be delivered at all. The same answer for everyone, so it reveals nothing about accounts. */
  get available() {
    return !!this.email;
  }

  /**
   * A link into the web app. The token goes in the fragment, which browsers do not send to any server, so it
   * stays out of access logs and Referer headers.
   */
  link(path: string, token?: string) {
    const [origin] = parseOrigins(this.config.get('WEB_ORIGIN', { infer: true }));
    return `${origin}${path}${token ? `#token=${token}` : ''}`;
  }

  /** Runs work after the response, so how long it takes says nothing about what was found. */
  later(work: () => Promise<unknown>) {
    const task = Promise.resolve()
      .then(work)
      .catch((error: unknown) => this.logger.error(`Account email work failed: ${(error as Error).name}`))
      .finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  /** Waits for work started with `later`, including work it started. */
  async settled() {
    while (this.pending.size) await Promise.all(this.pending);
  }

  async send(to: string, subject: string, body: string) {
    const result = await this.email?.send({ idempotencyKey: randomUUID(), to, subject, body });
    // The category is a fixed word; neither the address nor the message is logged.
    if (result && !result.ok) this.logger.warn(`Account email was not accepted by the provider: ${result.category}`);
  }
}
