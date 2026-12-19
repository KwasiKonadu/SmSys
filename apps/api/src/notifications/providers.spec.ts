import webpush from 'web-push';
import { vi } from 'vitest';
import { classifyStatus, configuredProviders, HttpProvider, WebPushProvider } from './providers.js';
import { allowedEndpoint, DEFAULT_PUSH_HOSTS, open, seal } from './subscription-crypto.js';

const message = { idempotencyKey: 'd-1', to: 'ama@example.test', subject: 'Hi', body: '<b>one</b>' };
const answering = (status: number, body: unknown = {}) => vi.fn(async (..._args: Parameters<typeof fetch>) => new Response(JSON.stringify(body), { status }));

describe('notification providers', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends email with escaped HTML, an idempotency key and the provider reference', async () => {
    const fetcher = answering(202, { id: 'ref-9' });
    const provider = new HttpProvider('EMAIL', { url: 'https://mail.test/send', from: 'school@example.test', token: 'secret' }, fetcher);
    expect(await provider.send(message)).toEqual({ ok: true, reference: 'ref-9' });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://mail.test/send');
    expect(init!.headers).toMatchObject({ Authorization: 'Bearer secret', 'Idempotency-Key': 'd-1' });
    expect(JSON.parse(init!.body as string)).toEqual({ from: 'school@example.test', to: 'ama@example.test', subject: 'Hi', text: '<b>one</b>', html: '<p>&lt;b&gt;one&lt;/b&gt;</p>' });
  });

  it('sends SMS in its own format', async () => {
    const fetcher = answering(200);
    await new HttpProvider('SMS', { url: 'https://sms.test', from: 'SCHOOL' }, fetcher).send({ ...message, to: '+233241234567' });
    expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual({ from: 'SCHOOL', to: '+233241234567', message: '<b>one</b>' });
  });

  it('separates temporary from permanent failures without keeping response text', async () => {
    for (const status of [408, 429, 500, 503]) expect(classifyStatus(status)).toMatchObject({ ok: false, permanent: false });
    for (const status of [400, 401, 422]) expect(classifyStatus(status)).toMatchObject({ ok: false, permanent: true });
    const refused = await new HttpProvider('SMS', { url: 'https://sms.test', from: 'S' }, answering(400, { error: '+233241234567 is bad' })).send(message);
    expect(refused).toEqual({ ok: false, permanent: true, category: 'PROVIDER_REFUSED', detail: 'HTTP 400' });
    const down = new HttpProvider('SMS', { url: 'https://sms.test', from: 'S' }, vi.fn(async () => { throw new Error('boom'); }));
    expect(await down.send(message)).toEqual({ ok: false, permanent: false, category: 'NETWORK' });
  });

  it('reports a gone push subscription', async () => {
    const push = new WebPushProvider({ publicKey: 'p', privateKey: 'k', subject: 'mailto:a@example.test' });
    const target = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'a', auth: 'b' } };
    vi.spyOn(webpush, 'sendNotification').mockResolvedValueOnce({ statusCode: 201, body: '', headers: {} });
    expect(await push.send({ ...message, to: target })).toMatchObject({ ok: true });
    vi.spyOn(webpush, 'sendNotification').mockRejectedValueOnce({ statusCode: 410 });
    expect(await push.send({ ...message, to: target })).toMatchObject({ ok: false, permanent: true, goneSubscription: true });
    vi.spyOn(webpush, 'sendNotification').mockRejectedValueOnce({ statusCode: 500 });
    expect(await push.send({ ...message, to: target })).toMatchObject({ ok: false, permanent: false });
  });

  it('configures only the channels that have all their settings', () => {
    const only = (env: Record<string, string>) => configuredProviders((k) => env[k]).map((p) => p.channel);
    expect(only({})).toEqual([]);
    expect(only({ EMAIL_PROVIDER_URL: 'https://m.test' })).toEqual([]);
    expect(only({ EMAIL_PROVIDER_URL: 'https://m.test', EMAIL_FROM: 'a@b.test', VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k' })).toEqual(['EMAIL']);
    expect(only({ VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k', NOTIFICATION_ENCRYPTION_KEY: 'x' })).toEqual(['PUSH']);
  });

  it('encrypts subscriptions and accepts only known push services', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const target = { endpoint: 'https://fcm.googleapis.com/abc', keys: { p256dh: 'p', auth: 'a' } };
    const sealed = seal(target, key);
    expect(sealed).not.toContain('fcm');
    expect(open(sealed, key)).toEqual(target);
    expect(() => open(sealed, Buffer.alloc(32, 8).toString('base64'))).toThrow();
    for (const good of ['https://fcm.googleapis.com/a', 'https://web.push.apple.com/a', 'https://x.notify.windows.com/a']) expect(allowedEndpoint(good, DEFAULT_PUSH_HOSTS), good).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/a', 'https://127.0.0.1/a', 'https://fcm.googleapis.com.evil.test/a', 'https://user@fcm.googleapis.com/a', 'https://fcm.googleapis.com:8443/a', 'nonsense']) {
      expect(allowedEndpoint(bad, DEFAULT_PUSH_HOSTS), bad).toBe(false);
    }
  });
});
