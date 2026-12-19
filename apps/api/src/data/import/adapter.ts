import { HttpException } from '@nestjs/common';
import type { z } from 'zod';
import type { SchoolContext } from '../../access/school-context.js';
import type { SchoolPermissionKey } from '../../access/permission-catalog.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { ImportType } from '../../generated/prisma/enums.js';
import type { Field, ImportOptions, Values } from './fields.js';

export type Mode = 'CREATE_ONLY' | 'SAFE_UPDATE' | 'HISTORICAL';

export interface Context {
  /** A transaction while processing (holding the school's lock); a plain client while previewing. */
  tx: Prisma.TransactionClient;
  school: SchoolContext;
  mode: Mode;
  options: ImportOptions;
  currency: string;
  /** The school's calendar date, `YYYY-MM-DD`. */
  today: string;
  /** True while previewing, when nothing earlier in the file has been written yet. */
  preview: boolean;
  /** What a person decided about a possible duplicate. */
  decision?: { action: 'CREATE' | 'USE' | 'SKIP'; id?: string };
  /** The source line, and what rows before it will have created (preview only). */
  line: number;
  pending: Map<string, unknown>;
}

export type Plan =
  /** Will write. `keys` name the record, so the same record twice in one file is noticed. */
  | { outcome: 'CREATE' | 'UPDATE'; keys: string[]; note?: string; apply: () => Promise<string> }
  /** Already there, exactly: nothing to do. */
  | { outcome: 'SKIP'; keys: string[]; message: string }
  | { outcome: 'CONFLICT'; keys?: string[]; message: string }
  | { outcome: 'INVALID'; messages: string[] }
  /** Might be a duplicate: a person decides. */
  | { outcome: 'REVIEW'; keys: string[]; message: string; candidates: { id: string; label: string }[] };

export interface Adapter {
  type: ImportType;
  label: string;
  /** Goes up when a field is added, removed or changes meaning; saved templates are checked against it. */
  schemaVersion: number;
  fields: Field[];
  modes: readonly Mode[];
  /** Whether unmapped columns can be kept as school-defined extra fields. */
  extra?: boolean;
  /** What the person approving must be allowed to do, beyond approving imports. */
  permissions: SchoolPermissionKey[];
  plan(context: Context, values: Values): Promise<Plan>;
  /** After the last row, with the identifiers of what was written. */
  finish?(context: Omit<Context, 'line' | 'pending' | 'decision'>, ids: string[]): Promise<string | undefined>;
}

export const invalid = (...messages: string[]): Plan => ({ outcome: 'INVALID', messages });
export const skip = (key: string, message: string): Plan => ({ outcome: 'SKIP', keys: [key], message });
export const conflict = (message: string, key?: string): Plan => ({ outcome: 'CONFLICT', message, keys: key ? [key] : undefined });

/** The module's own request schema decides what is acceptable, so imports and forms agree. */
export function check<T extends z.ZodType>(schema: T, input: unknown, fields: Field[]): { data: z.output<T> } | { plan: Plan } {
  const result = schema.safeParse(input);
  if (result.success) return { data: result.data };
  const label = (path: PropertyKey[]) => fields.find((f) => f.key === path.at(-1))?.label ?? path.join('.');
  return { plan: invalid(...result.error.issues.map((i) => `${label(i.path)}: ${i.message}`)) };
}

/** The words of a refusal from a business service; anything else is a fault, not something to show. */
export function messageOf(error: unknown): string | null {
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse();
  if (typeof body === 'string') return body;
  const { message, fields } = body as { message?: string | string[]; fields?: Record<string, string> };
  if (fields) return Object.values(fields).join('; ');
  return Array.isArray(message) ? message.join('; ') : (message ?? error.message);
}
