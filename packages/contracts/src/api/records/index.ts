import { z } from 'zod';
import { apiPath, type ApiRoute } from '../../api.js';
import { GlobalIdSchema } from '../../global-id.js';
import { storableText } from '../storable-text.js';

export const RECORDS_ROUTES = {
  create: { method: 'post', path: apiPath('/records') },
  list: { method: 'get', path: apiPath('/records') },
  get: { method: 'get', path: apiPath('/records/{id}') },
  update: { method: 'patch', path: apiPath('/records/{id}') },
  history: { method: 'get', path: apiPath('/records/{id}/history') },
} as const satisfies Record<string, ApiRoute>;

const timestamp = z.iso.datetime({ offset: true });
const revision = z.number().int().positive();
const createdBy = z.enum(['user', 'ai']);

export const NoteFieldsSchema = z
  .object({
    title: storableText(z.string().trim().min(1).max(200)),
    body: storableText(z.string().max(50_000)),
  })
  .meta({ id: 'NoteFields' });

export const CreateNoteRequestSchema = z
  .object({ id: z.uuidv7().lowercase(), type: z.literal('note'), fields: NoteFieldsSchema })
  .meta({
    id: 'CreateNoteRequest',
    description:
      'The client makes the id. A repeat of the same create answers 200 with the note as it is now.',
  });

export const UpdateNoteRequestSchema = z
  .object({
    baseRevision: revision,
    fields: NoteFieldsSchema.partial().refine(
      (fields) => Object.keys(fields).length > 0,
      'At least one field must change',
    ),
  })
  .meta({ id: 'UpdateNoteRequest' });

export const RecordIdParamsSchema = z.object({ id: GlobalIdSchema });

export const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(512).optional(),
});

const RECORD_TIMESTAMPS =
  'createdAt and createdBy belong to revision 1; updatedAt to the latest one';
const versionFields = { revision, fields: NoteFieldsSchema, createdAt: timestamp, createdBy };

export const NoteRecordSchema = z
  .object({ id: GlobalIdSchema, type: z.literal('note'), ...versionFields, updatedAt: timestamp })
  .meta({ id: 'NoteRecord', description: RECORD_TIMESTAMPS });

export const NoteVersionSchema = z
  .object({ recordId: GlobalIdSchema, ...versionFields })
  .meta({ id: 'NoteVersion' });

const nextCursor = z.string().min(1).max(512).nullable();

export const NoteRecordPageSchema = z
  .object({ items: z.array(NoteRecordSchema), nextCursor })
  .meta({ id: 'NoteRecordPage' });

export const NoteVersionPageSchema = z
  .object({ items: z.array(NoteVersionSchema), nextCursor })
  .meta({ id: 'NoteVersionPage' });

export type NoteFields = z.infer<typeof NoteFieldsSchema>;
export type CreateNoteRequest = z.infer<typeof CreateNoteRequestSchema>;
export type UpdateNoteRequest = z.infer<typeof UpdateNoteRequestSchema>;
export type RecordIdParams = z.infer<typeof RecordIdParamsSchema>;
export type ListQuery = z.infer<typeof ListQuerySchema>;
export type NoteRecord = z.infer<typeof NoteRecordSchema>;
export type NoteVersion = z.infer<typeof NoteVersionSchema>;
export type NoteRecordPage = z.infer<typeof NoteRecordPageSchema>;
export type NoteVersionPage = z.infer<typeof NoteVersionPageSchema>;
