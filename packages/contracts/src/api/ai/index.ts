import { z } from 'zod';
import { apiPath, type ApiRoute } from '../../api.js';
import { GlobalIdSchema } from '../../global-id.js';
import { storableText } from '../storable-text.js';

export const AI_ROUTES = {
  sendMessage: { method: 'post', path: apiPath('/ai/messages') },
} as const satisfies Record<string, ApiRoute>;

export const SendMessageRequestSchema = z
  .object({ text: storableText(z.string().trim().min(1).max(8000)) })
  .meta({ id: 'SendMessageRequest' });

export const SendMessageResponseSchema = z
  .object({ reply: z.string().max(16_000), recordId: GlobalIdSchema.nullable() })
  .meta({ id: 'SendMessageResponse' });

export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;
export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;
