import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { PushTarget } from './providers.js';

/** AES-256-GCM over the whole subscription: the endpoint is a capability and the keys are secrets. */
export function seal(target: PushTarget, key: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(target), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

export function open(secret: string, key: string): PushTarget {
  const [iv, tag, data] = secret.split('.').map((p) => Buffer.from(p, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')) as PushTarget;
}

export const endpointHash = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');

export const DEFAULT_PUSH_HOSTS = 'fcm.googleapis.com,updates.push.services.mozilla.com,.push.apple.com,.notify.windows.com';

/** The server posts to this address, so only known push services are accepted. */
export function allowedEndpoint(endpoint: string, hosts: string) {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  return hosts.split(',').map((h) => h.trim()).filter(Boolean).some((h) => (h.startsWith('.') ? url.hostname.endsWith(h) : url.hostname === h));
}
