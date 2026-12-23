import { z } from 'zod';
import { defineEvent } from './define.js';

const userId = z.string().min(1).max(128);
const deviceId = z.string().min(1).max(128);

export const LoginMethodSchema = z.enum([
  'device_token',
  'totp',
  'recovery_code',
  'passkey',
  'pairing_code',
]);
export const DeviceRevocationReasonSchema = z.enum(['user', 'security', 'expired']);
export const DevicePlatformSchema = z.enum(['android', 'windows', 'linux', 'web', 'extension']);

export const authLoginSucceeded = defineEvent(
  'auth.login.succeeded',
  1,
  z.strictObject({
    userId,
    deviceId: deviceId.optional(),
    method: LoginMethodSchema,
  }),
  'A sign-in succeeded.',
);

export const authLoginFailed = defineEvent(
  'auth.login.failed',
  1,
  z.strictObject({
    userId: userId.optional(),
    deviceId: deviceId.optional(),
    method: LoginMethodSchema,
    reason: z.enum([
      'invalid_code',
      'invalid_token',
      'expired',
      'revoked',
      'locked',
      'unknown_device',
    ]),
  }),
  'A sign-in failed; notifications counts these for security alerts.',
);

export const authDeviceRegistered = defineEvent(
  'auth.device.registered',
  1,
  z.strictObject({
    userId,
    deviceId,
    platform: DevicePlatformSchema,
  }),
  'A new device was connected and received a device token.',
);

export const authDeviceRevoked = defineEvent(
  'auth.device.revoked',
  1,
  z.strictObject({
    userId,
    deviceId,
    reason: DeviceRevocationReasonSchema,
  }),
  'A device token was revoked; services drop what they keep for that device.',
);

export const authEvents = [
  authLoginSucceeded,
  authLoginFailed,
  authDeviceRegistered,
  authDeviceRevoked,
] as const;
