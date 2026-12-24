import { z } from 'zod';
import { apiPath, PATHS, type ApiRoute } from '../../api.js';
import { DevicePlatformSchema } from '../../events/auth.js';
import { JWT_PATTERN } from '../../headers.js';

export const AUTH_ROUTES = {
  totpEnrol: { method: 'post', path: apiPath('/auth/totp/enrol') },
  totpConfirm: { method: 'post', path: apiPath('/auth/totp/confirm') },
  login: { method: 'post', path: apiPath('/auth/login') },
  refresh: { method: 'post', path: apiPath('/auth/refresh') },
  verify: { method: 'get', path: PATHS.forwardAuthVerify },
} as const satisfies Record<string, ApiRoute>;

export const ACCESS_TOKEN_TTL_SECONDS = 600;
export const REFRESH_COOKIE_NAME = 'hub_refresh';

const id = z.string().min(1).max(128);
const deviceToken = z.string().min(32).max(512);

export const TotpCodeSchema = z.string().regex(/^\d{6}$/, 'Code must be 6 digits');

export const DeviceSchema = z
  .object({ name: z.string().trim().min(1).max(64), platform: DevicePlatformSchema })
  .meta({ id: 'Device' });

export const TotpEnrolmentResponseSchema = z
  .object({
    enrolmentId: z.uuid(),
    secret: z.string().regex(/^[A-Z2-7]{32,128}$/),
    otpauthUri: z.string().startsWith('otpauth://totp/').max(512),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'TotpEnrolmentResponse' });

export const TotpConfirmRequestSchema = z
  .object({ enrolmentId: z.uuid(), code: TotpCodeSchema, device: DeviceSchema })
  .meta({ id: 'TotpConfirmRequest' });

export const LoginRequestSchema = z
  .object({ code: TotpCodeSchema, device: DeviceSchema })
  .meta({ id: 'LoginRequest' });

export const SessionResponseSchema = z
  .object({
    accessToken: z.string().regex(JWT_PATTERN),
    tokenType: z.literal('Bearer'),
    expiresIn: z.number().int().positive(),
    userId: id,
    deviceId: id,
    deviceToken,
  })
  .meta({ id: 'SessionResponse' });

export const RefreshRequestSchema = z.object({ deviceToken }).meta({ id: 'RefreshRequest' });

export const RefreshCookiesSchema = z.object({ [REFRESH_COOKIE_NAME]: deviceToken.optional() });

export type TotpEnrolmentResponse = z.infer<typeof TotpEnrolmentResponseSchema>;
export type TotpConfirmRequest = z.infer<typeof TotpConfirmRequestSchema>;
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type SessionResponse = z.infer<typeof SessionResponseSchema>;
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;
export type RefreshCookies = z.infer<typeof RefreshCookiesSchema>;
export type Device = z.infer<typeof DeviceSchema>;
