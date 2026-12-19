import { z } from 'zod';
import { AUDIENCE_TYPES, CATEGORIES, CHANNELS } from './catalogue.js';
import { LIMITS } from './render.js';

const channel = z.enum(CHANNELS);
const unique = <T>(list: T[]) => new Set(list).size === list.length;

export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const eventParams = z.object({ schoolId: z.uuid(), eventType: z.string().max(60) });
export const templateParams = z.object({ schoolId: z.uuid(), eventType: z.string().max(60), channel });
export const ownParams = z.object({ id: z.uuid() });

export const audienceSchema = z
  .object({
    type: z.enum(AUDIENCE_TYPES).exclude(['SUBJECT_USER']),
    filter: z.enum(['ALL', 'PRIMARY', 'FINANCIAL', 'EDUCATIONAL']).optional(),
    roleId: z.uuid().optional(),
    groupId: z.uuid().optional(),
    userIds: z.array(z.uuid()).min(1).max(100).optional(),
  })
  .strict();

export const ruleSchema = z
  .object({
    enabled: z.boolean(),
    channels: z.array(channel).max(4).refine(unique, 'A channel is listed twice'),
    audiences: z.array(audienceSchema).max(20),
    batchMinutes: z.number().int().min(5).max(1440).nullable().default(null),
  })
  .strict();

export const groupSchema = z.object({ name: z.string().trim().min(2).max(60), userIds: z.array(z.uuid()).max(500).default([]) }).strict();

export const templateSchema = z
  .object({ name: z.string().trim().min(2).max(80), subject: z.string().trim().min(1).max(LIMITS.subject), body: z.string().trim().min(1).max(LIMITS.body), active: z.boolean().default(true) })
  .strict();

const page = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) };
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const activityQuery = z.object({
  ...page,
  eventType: z.string().max(60).optional(),
  recipient: z.string().trim().max(100).optional(),
  channel: channel.optional(),
  status: z.enum(['PENDING', 'PROCESSING', 'SENT', 'DELIVERED', 'RETRY_SCHEDULED', 'FAILED', 'CANCELLED', 'SKIPPED']).optional(),
  from: day.optional(),
  to: day.optional(),
});

export const inboxQuery = z.object({ ...page, unread: z.enum(['true', 'false']).optional(), schoolId: z.uuid().optional() });
export const readAllSchema = z.object({ ids: z.array(z.uuid()).min(1).max(100).optional(), schoolId: z.uuid().optional() }).strict();
export const preferenceQuery = z.object({ schoolId: z.uuid() });
export const preferenceSchema = z
  .object({ schoolId: z.uuid(), preferences: z.array(z.object({ category: z.enum([...CATEGORIES, '*']), channel, enabled: z.boolean() }).strict()).min(1).max(40) })
  .strict();
export const subscriptionSchema = z
  .object({ endpoint: z.url().max(1000), keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }).strict(), label: z.string().trim().max(80).optional() })
  .strict();

export type RuleInput = z.infer<typeof ruleSchema>;
export type ActivityQuery = z.infer<typeof activityQuery>;

export const contactsQuery = z.object({ ...page, kind: z.enum(['PERSON', 'STAFF']).default('PERSON'), search: z.string().trim().max(100).optional() });
export const contactParams = z.object({ schoolId: z.uuid(), kind: z.enum(['PERSON', 'STAFF']), id: z.uuid() });
export const contactPreferenceSchema = z.object({ channel: z.enum(['EMAIL', 'SMS']), allowed: z.boolean(), note: z.string().trim().min(3).max(300).optional(), confirmConsent: z.boolean().optional() }).strict();
const token = z.string().min(20).max(100);
export const tokenParams = z.object({ token });
export const tokenBody = z.object({ token }).strict();
export const smsReplySchema = z.object({ from: z.string().min(5).max(30), text: z.string().max(1000), id: z.string().min(1).max(200).optional() });
