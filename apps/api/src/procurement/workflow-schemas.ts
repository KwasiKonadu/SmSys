import { z } from 'zod';

export const MAX_LEVELS = 10;

const levelName = z
  .string()
  .trim()
  .transform((v) => v.replace(/\s+/g, ' '))
  .pipe(
    z
      .string()
      .max(60, 'A level name can be at most 60 characters')
      .regex(/^\P{Cc}*$/u, 'A level name cannot contain control characters')
      .regex(/[\p{L}\p{N}]/u, 'Name every level'),
  );

/** The levels in the order they are to be passed. `basedOn` is the draft the person edited from, if there was one. */
export const workflowDraftSchema = z
  .object({
    levels: z.array(z.object({ name: levelName }).strict()).min(1, 'A workflow needs at least one level').max(MAX_LEVELS, `At most ${MAX_LEVELS} levels`),
    basedOn: z.uuid().nullable(),
  })
  .strict();
export const workflowVersionSchema = z.object({ versionId: z.uuid() }).strict();

export type WorkflowDraft = z.infer<typeof workflowDraftSchema>;
