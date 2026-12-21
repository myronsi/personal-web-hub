import { z } from 'zod';
import { ServiceNameSchema } from './services.js';

/**
 * Two kinds of short-lived EdDSA (Ed25519) JWTs (ADR 031):
 * - the identity assertion that auth returns from ForwardAuth (`x-hub-identity`);
 * - service tokens for internal service-to-service calls (`Authorization: Bearer`).
 */
export const IDENTITY_ASSERTION_ISSUER = 'auth';
export const IDENTITY_ASSERTION_AUDIENCE = 'hub';
export const IDENTITY_ASSERTION_TTL_SECONDS = 60;
export const SERVICE_TOKEN_TTL_SECONDS = 60;
/** Allowed clock difference when checking `exp`/`iat`. */
export const TOKEN_CLOCK_TOLERANCE_SECONDS = 5;
export const TOKEN_ALGORITHM = 'EdDSA';

const numericDate = z.number().int().nonnegative();

export const IdentityAssertionClaimsSchema = z.object({
  iss: z.literal(IDENTITY_ASSERTION_ISSUER),
  aud: z.literal(IDENTITY_ASSERTION_AUDIENCE),
  kind: z.literal('user'),
  sub: z.string().min(1).max(128),
  /** Device the request came from, when the user signed in with a device token. */
  did: z.string().min(1).max(128).optional(),
  iat: numericDate,
  exp: numericDate,
  jti: z.string().min(1).max(64),
});
export type IdentityAssertionClaims = z.infer<typeof IdentityAssertionClaimsSchema>;

/** Scope: `<service>:<permission>`, e.g. `records:write` or `records:tool.create_record`. */
export const SCOPE_PATTERN = /^[a-z][a-z0-9-]*:[a-z][a-z0-9_.-]*$/;

export const ServiceTokenClaimsSchema = z.object({
  iss: ServiceNameSchema,
  sub: ServiceNameSchema,
  aud: ServiceNameSchema,
  kind: z.literal('service'),
  /** Space-separated scopes, as in OAuth 2.0. */
  scope: z
    .string()
    .max(1024)
    .refine(
      (value) => value.split(' ').every((scope) => SCOPE_PATTERN.test(scope)),
      'Invalid scope',
    )
    .optional(),
  /** The user on whose behalf the call is made (RFC 8693 `act`-style), e.g. an AI tool call. */
  act: z.object({ sub: z.string().min(1).max(128) }).optional(),
  iat: numericDate,
  exp: numericDate,
  jti: z.string().min(1).max(64),
});
export type ServiceTokenClaims = z.infer<typeof ServiceTokenClaimsSchema>;
