import { GlobalIdSchema } from '@hub/contracts';
import { z } from 'zod';

// In a real service these live in packages/contracts (agreed with the COO).
export const CreateRecordSchema = z
  .strictObject({
    type: z.enum(['note', 'task']),
    title: z.string().trim().min(1).max(200),
  })
  .meta({ id: 'CreateRecord' });

export const RecordSchema = z
  .object({
    id: GlobalIdSchema,
    type: z.string(),
    title: z.string(),
    createdAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'Record' });

export type CreateRecord = z.infer<typeof CreateRecordSchema>;
export type RecordDto = z.infer<typeof RecordSchema>;
