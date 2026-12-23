import { z } from 'zod';

export const HEADERS = {
  requestId: 'x-request-id',
  traceparent: 'traceparent',
  authorization: 'authorization',
  userId: 'x-hub-user-id',
  deviceId: 'x-hub-device-id',
  identity: 'x-hub-identity',
  idempotencyKey: 'idempotency-key',
} as const;

export const FORWARD_AUTH_RESPONSE_HEADERS = [
  'X-Hub-User-Id',
  'X-Hub-Device-Id',
  'X-Hub-Identity',
] as const;

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const opaqueId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const ForwardAuthHeadersSchema = z.object({
  [HEADERS.userId]: opaqueId,
  [HEADERS.deviceId]: opaqueId.optional(),
  [HEADERS.identity]: z.string().regex(JWT_PATTERN),
});

export type ForwardAuthHeaders = z.infer<typeof ForwardAuthHeadersSchema>;
