import type { Channel } from './catalogue.js';

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;
export const LIMITS = { subject: 150, body: 4000, sms: 480 } as const;

/** Why a template cannot be used. Only `{{name}}` of a listed variable is understood; nothing is ever evaluated. */
export function templateProblems(text: string, variables: readonly string[], field: string) {
  const problems: string[] = [];
  for (const match of text.matchAll(PLACEHOLDER)) if (!variables.includes(match[1])) problems.push(`${field}: {{${match[1]}}} is not available for this event`);
  if (/\{\{|\}\}/.test(text.replace(PLACEHOLDER, ''))) problems.push(`${field}: only simple {{variable}} placeholders are allowed`);
  return problems;
}

// eslint-disable-next-line no-control-regex -- removing control characters is the point
const clean = (value: string) => value.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, ' ');
export const oneLine = (value: string) => clean(value).replace(/\s+/g, ' ').trim();
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Fills placeholders once: a value that looks like a placeholder is left as text. */
export const fill = (text: string, values: Record<string, string>) => text.replace(PLACEHOLDER, (_m, name: string) => oneLine(values[name] ?? ''));

/** The text for one channel. Subjects never contain line breaks; SMS is one short line. */
export function render(channel: Channel, template: { subject: string; body: string }, values: Record<string, string>) {
  const subject = oneLine(fill(template.subject, values)).slice(0, LIMITS.subject);
  const filled = clean(fill(template.body, values));
  const body = channel === 'SMS' ? oneLine(filled).slice(0, LIMITS.sms) : filled.slice(0, LIMITS.body);
  return { subject, body };
}

export const emailHtml = (body: string) => `<p>${escapeHtml(body).replace(/\n/g, '<br>')}</p>`;

const DIAL: Record<string, string> = { GH: '233', NG: '234', KE: '254', ZA: '27', GB: '44', US: '1', CI: '225', TG: '228', BF: '226', UG: '256', TZ: '255', RW: '250' };

/** E.164 form, or null when the number cannot be read with confidence. A local number needs the school's country. */
export function normalizePhone(phone: string | null | undefined, countryCode: string) {
  if (!phone) return null;
  let value = phone.replace(/[\s().-]/g, '');
  if (value.startsWith('00')) value = `+${value.slice(2)}`;
  if (value.startsWith('0') && DIAL[countryCode]) value = `+${DIAL[countryCode]}${value.slice(1)}`;
  return /^\+[1-9]\d{7,14}$/.test(value) ? value : null;
}

export const maskDestination = (value: string) => {
  const [local, domain] = value.split('@');
  return domain ? `${local.slice(0, 1)}***@${domain}` : `***${value.slice(-3)}`;
};

export const MAX_ATTEMPTS = 5;
const BACKOFF_MINUTES = [1, 5, 30, 120];
/** How long to wait after the given attempt (1-based), or null when there are none left. */
export const retryDelayMs = (attempts: number) => (attempts >= MAX_ATTEMPTS ? null : BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)] * 60_000);

/** The next boundary of a batching window, counted from midnight UTC. */
export const nextWindow = (now: Date, minutes: number) => new Date(Math.ceil((now.getTime() + 1) / (minutes * 60_000)) * minutes * 60_000);
