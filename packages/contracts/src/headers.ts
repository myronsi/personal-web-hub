import { z } from 'zod';

/** HTTP headers used between Traefik, services and clients (lowercase, as Node exposes them). */
export const HEADERS = {
  requestId: 'x-request-id',
  traceparent: 'traceparent',
  authorization: 'authorization',
  /** Set by Traefik from the ForwardAuth response; clients cannot set them (Traefik replaces them). */
  userId: 'x-hub-user-id',
  deviceId: 'x-hub-device-id',
  /** Signed identity assertion (JWT from auth), proves the two headers above came via ForwardAuth. */
  identity: 'x-hub-identity',
} as const;

/**
 * Headers that `auth /v1/auth/verify` returns and Traefik copies to the forwarded request
 * (`authResponseHeaders` of the ForwardAuth middleware). Traefik first deletes any value
 * the client sent for these headers.
 */
export const FORWARD_AUTH_RESPONSE_HEADERS = [
  'X-Hub-User-Id',
  'X-Hub-Device-Id',
  'X-Hub-Identity',
] as const;

/** Accepted incoming `x-request-id`; anything else is replaced by a new id. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const opaqueId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

/** Headers a service receives on an external request that passed ForwardAuth. */
export const ForwardAuthHeadersSchema = z.object({
  [HEADERS.userId]: opaqueId,
  [HEADERS.deviceId]: opaqueId.optional(),
  [HEADERS.identity]: z.string().regex(JWT_PATTERN),
});

export type ForwardAuthHeaders = z.infer<typeof ForwardAuthHeadersSchema>;
