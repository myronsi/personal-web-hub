import { z } from 'zod';
import { ServiceNameSchema } from './services.js';

export const IDENTITY_ASSERTION_ISSUER = 'auth';
export const IDENTITY_ASSERTION_AUDIENCE = 'hub';
export const IDENTITY_ASSERTION_TTL_SECONDS = 60;
export const SERVICE_TOKEN_TTL_SECONDS = 60;
export const TOKEN_CLOCK_TOLERANCE_SECONDS = 5;
export const TOKEN_ALGORITHM = 'EdDSA';

const numericDate = z.number().int().nonnegative();

export const IdentityAssertionClaimsSchema = z.strictObject({
  iss: z.literal(IDENTITY_ASSERTION_ISSUER),
  aud: z.literal(IDENTITY_ASSERTION_AUDIENCE),
  kind: z.literal('user'),
  sub: z.string().min(1).max(128),
  did: z.string().min(1).max(128).optional(),
  iat: numericDate,
  exp: numericDate,
  jti: z.string().min(1).max(64),
});
export type IdentityAssertionClaims = z.infer<typeof IdentityAssertionClaimsSchema>;

export const SCOPE_PATTERN = /^[a-z][a-z0-9-]*:[a-z][a-z0-9_.-]*$/;

export const ServiceTokenClaimsSchema = z.strictObject({
  iss: ServiceNameSchema,
  sub: ServiceNameSchema,
  aud: ServiceNameSchema,
  kind: z.literal('service'),
  scope: z
    .string()
    .max(1024)
    .refine(
      (value) => value.split(' ').every((scope) => SCOPE_PATTERN.test(scope)),
      'Invalid scope',
    )
    .optional(),
  act: z.strictObject({ sub: z.string().min(1).max(128) }).optional(),
  iat: numericDate,
  exp: numericDate,
  jti: z.string().min(1).max(64),
});
export type ServiceTokenClaims = z.infer<typeof ServiceTokenClaimsSchema>;
