import { z } from 'zod';
import { CHANNELS } from './catalogue.js';

const channel = z.enum(CHANNELS);

export const idParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
export const ownParams = z.object({ id: z.uuid() });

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

export const inboxQuery = z.object({ ...page, unread: z.enum(['true', 'false']).optional(), schoolId: z.uuid().optional(), topic: z.enum(['procurement']).optional() });
export const readAllSchema = z.object({ ids: z.array(z.uuid()).min(1).max(100).optional(), schoolId: z.uuid().optional() }).strict();
export const subscriptionSchema = z
  .object({ endpoint: z.url().max(1000), keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }).strict(), label: z.string().trim().max(80).optional() })
  .strict();

export type ActivityQuery = z.infer<typeof activityQuery>;

const token = z.string().min(20).max(100);
export const tokenParams = z.object({ token });
export const tokenBody = z.object({ token }).strict();
export const smsReplySchema = z.object({ from: z.string().min(5).max(30), text: z.string().max(1000), id: z.string().min(1).max(200).optional() });
