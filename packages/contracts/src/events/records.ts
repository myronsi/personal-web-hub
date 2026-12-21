import { z } from 'zod';
import { GlobalIdSchema } from '../global-id.js';
import { defineEvent } from './define.js';

/** Record type slug from `record_types`, e.g. `note`, `task`, `meeting`, `document`. */
export const RecordTypeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
/** Names of the fields that changed; values are read through the records API. */
const changedFields = z.array(z.string().min(1).max(64)).max(256);

export const LinkKindSchema = z.enum(['relates_to', 'participant', 'outcome', 'source']);

export const recordsRecordCreated = defineEvent(
  'records.record.created',
  1,
  z.strictObject({
    recordId: GlobalIdSchema,
    recordType: RecordTypeSchema,
    revision: z.number().int().positive(),
    changedFields,
    createdBy: z.enum(['user', 'ai']),
  }),
  'A record was created.',
);

export const recordsRecordUpdated = defineEvent(
  'records.record.updated',
  1,
  z.strictObject({
    recordId: GlobalIdSchema,
    recordType: RecordTypeSchema,
    revision: z.number().int().positive(),
    changedFields,
    updatedBy: z.enum(['user', 'ai']),
  }),
  'A record changed; a new revision is in record_versions.',
);

export const recordsRecordDeleted = defineEvent(
  'records.record.deleted',
  1,
  z.strictObject({
    recordId: GlobalIdSchema,
    recordType: RecordTypeSchema,
  }),
  'A record was deleted.',
);

export const recordsLinkChanged = defineEvent(
  'records.link.changed',
  1,
  z.strictObject({
    linkId: z.string().min(1).max(64),
    from: GlobalIdSchema,
    to: GlobalIdSchema,
    kind: LinkKindSchema,
    change: z.enum(['created', 'removed', 'broken']),
    createdBy: z.enum(['user', 'ai']),
  }),
  'A link between two Hub objects was created, removed or marked broken.',
);

export const recordsEvents = [
  recordsRecordCreated,
  recordsRecordUpdated,
  recordsRecordDeleted,
  recordsLinkChanged,
] as const;
