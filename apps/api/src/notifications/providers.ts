import webpush from 'web-push';
import type { Env } from '../config/env.validation.js';
import type { Channel } from './catalogue.js';
import { emailHtml } from './render.js';

export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }
export interface OutgoingMessage {
  /** Stable across retries, for providers that can drop repeats. */
  idempotencyKey: string;
  to: string | PushTarget;
  subject: string;
  body: string;
  /** Email only: a one-click unsubscribe address for the List-Unsubscribe header. */
  unsubscribeUrl?: string;
}
export type SendResult =
  | { ok: true; reference?: string; delivered?: boolean }
  /** `category` is a fixed word and `detail` a status code: provider response text is never kept. */
  | { ok: false; permanent: boolean; category: string; detail?: string; goneSubscription?: boolean };

export interface ChannelProvider {
  readonly channel: Exclude<Channel, 'IN_APP'>;
  readonly name: string;
  send(message: OutgoingMessage): Promise<SendResult>;
}

/** The configured providers. A channel without one is reported as unavailable, never as sent. */
export const CHANNEL_PROVIDERS = Symbol('CHANNEL_PROVIDERS');

const TIMEOUT_MS = 10_000;

export function classifyStatus(status: number): SendResult {
  const temporary = status === 408 || status === 425 || status === 429 || status >= 500;
  return { ok: false, permanent: !temporary, category: temporary ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REFUSED', detail: `HTTP ${status}` };
}

/** A JSON-over-HTTPS email or SMS gateway. A provider with another request format is another implementation. */
export class HttpProvider implements ChannelProvider {
  readonly name = 'http';
  constructor(
    readonly channel: 'EMAIL' | 'SMS',
    private readonly options: { url: string; token?: string; from: string },
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(message: OutgoingMessage): Promise<SendResult> {
    const payload = this.channel === 'EMAIL'
      ? { from: this.options.from, to: message.to, subject: message.subject, text: message.body, html: emailHtml(message.body), ...(message.unsubscribeUrl && { unsubscribeUrl: message.unsubscribeUrl }) }
      : { from: this.options.from, to: message.to, message: message.body };
    try {
      const response = await this.fetcher(this.options.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': message.idempotencyKey, ...(this.options.token && { Authorization: `Bearer ${this.options.token}` }) },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
      if (!response.ok) return classifyStatus(response.status);
      const answer = (await response.json().catch(() => ({}))) as { id?: unknown };
      return { ok: true, ...(typeof answer.id === 'string' && { reference: answer.id.slice(0, 200) }) };
    } catch {
      return { ok: false, permanent: false, category: 'NETWORK' };
    }
  }
}

export class WebPushProvider implements ChannelProvider {
  readonly channel = 'PUSH';
  readonly name = 'web-push';
  constructor(private readonly vapid: { subject: string; publicKey: string; privateKey: string }) {}

  async send(message: OutgoingMessage): Promise<SendResult> {
    try {
      const response = await webpush.sendNotification(message.to as PushTarget, JSON.stringify({ title: message.subject, body: message.body }), {
        vapidDetails: this.vapid, TTL: 24 * 3600, timeout: TIMEOUT_MS,
      });
      return { ok: true, reference: response.headers.location?.slice(-100) };
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return { ok: false, permanent: true, category: 'SUBSCRIPTION_GONE', detail: `HTTP ${status}`, goneSubscription: true };
      return status ? classifyStatus(status) : { ok: false, permanent: false, category: 'NETWORK' };
    }
  }
}

export function configuredProviders(env: (key: keyof Env) => string | undefined): ChannelProvider[] {
  const providers: ChannelProvider[] = [];
  for (const channel of ['EMAIL', 'SMS'] as const) {
    const url = env(`${channel}_PROVIDER_URL`);
    const from = env(`${channel}_FROM`);
    if (url && from) providers.push(new HttpProvider(channel, { url, from, token: env(`${channel}_PROVIDER_TOKEN`) }));
  }
  const publicKey = env('VAPID_PUBLIC_KEY');
  const privateKey = env('VAPID_PRIVATE_KEY');
  if (publicKey && privateKey && env('NOTIFICATION_ENCRYPTION_KEY')) providers.push(new WebPushProvider({ publicKey, privateKey, subject: env('VAPID_SUBJECT') ?? 'mailto:admin@localhost.invalid' }));
  return providers;
}
