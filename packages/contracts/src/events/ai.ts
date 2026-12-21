import { z } from 'zod';
import { GlobalIdSchema } from '../global-id.js';
import { defineEvent } from './define.js';

export const ToolLevelSchema = z.enum(['read', 'suggest', 'write', 'modify', 'delete']);

export const aiMemoryUpdated = defineEvent(
  'ai.memory.updated',
  1,
  z.strictObject({
    factId: GlobalIdSchema,
    change: z.enum(['created', 'superseded', 'deleted']),
    /** The fact this one replaces: old facts are superseded, not deleted silently. */
    supersedes: GlobalIdSchema.optional(),
  }),
  'A fact in the user memory was added, replaced or deleted.',
);

export const aiActionExecuted = defineEvent(
  'ai.action.executed',
  1,
  z.strictObject({
    actionId: GlobalIdSchema,
    tool: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/),
    level: ToolLevelSchema,
    status: z.enum(['succeeded', 'failed', 'undone']),
    target: GlobalIdSchema.optional(),
    undoable: z.boolean(),
  }),
  'The AI executed (or undid) a tool call.',
);

export const aiDigestReady = defineEvent(
  'ai.digest.ready',
  1,
  z.strictObject({
    digestId: GlobalIdSchema,
    kind: z.enum(['daily', 'weekly']),
    periodStart: z.iso.datetime({ offset: true }),
    periodEnd: z.iso.datetime({ offset: true }),
  }),
  'A daily or weekly digest is ready for delivery; notifications fetches its text from ai.',
);

export const aiEvents = [aiMemoryUpdated, aiActionExecuted, aiDigestReady] as const;
