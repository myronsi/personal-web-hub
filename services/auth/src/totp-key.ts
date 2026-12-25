import { ConfigError } from '@hub/service-kit';

export const TOTP_KEY_BYTES = 32;

export function loadTotpKey(env: Record<string, string | undefined> = process.env): Uint8Array {
  const value = env['AUTH_TOTP_KEY'] ?? '';
  const key = Buffer.from(value, 'base64url');
  if (!/^[A-Za-z0-9_-]+$/.test(value) || key.length !== TOTP_KEY_BYTES) {
    throw new ConfigError([
      `AUTH_TOTP_KEY: must be ${TOTP_KEY_BYTES} random bytes as base64url without padding`,
    ]);
  }
  return new Uint8Array(key);
}
