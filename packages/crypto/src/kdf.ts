import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes, utf8ToBytes } from './bytes.js';
import { KEY_LENGTH } from './aead.js';

export interface Argon2idParams {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}

export const DEFAULT_ARGON2ID_PARAMS: Readonly<Argon2idParams> = Object.freeze({
  memoryKiB: 64 * 1024,
  iterations: 3,
  parallelism: 1,
});

export const MIN_ARGON2ID_PARAMS: Readonly<Argon2idParams> = Object.freeze({
  memoryKiB: 19 * 1024,
  iterations: 2,
  parallelism: 1,
});

export const SALT_LENGTH = 16;

export function generateSalt(): Uint8Array {
  return randomBytes(SALT_LENGTH);
}

export interface DeriveKeyOptions {
  params?: Argon2idParams;
  allowWeakParams?: boolean;
  onProgress?: (fraction: number) => void;
}

export async function deriveKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  options: DeriveKeyOptions = {},
): Promise<Uint8Array> {
  const params = options.params ?? DEFAULT_ARGON2ID_PARAMS;
  if (salt.length < SALT_LENGTH) {
    throw new RangeError(`Salt must be at least ${SALT_LENGTH} bytes`);
  }
  if (
    !options.allowWeakParams &&
    (params.memoryKiB < MIN_ARGON2ID_PARAMS.memoryKiB ||
      params.iterations < MIN_ARGON2ID_PARAMS.iterations)
  ) {
    throw new RangeError('Argon2id params are below the accepted minimum');
  }
  if (passphrase.length === 0) {
    throw new RangeError('Passphrase must not be empty');
  }
  return argon2idAsync(utf8ToBytes(passphrase.normalize('NFKC')), salt, {
    m: params.memoryKiB,
    t: params.iterations,
    p: params.parallelism,
    dkLen: KEY_LENGTH,
    asyncTick: 10,
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
}

export function deriveSubkey(
  masterKey: Uint8Array,
  purpose: string,
  length: number = KEY_LENGTH,
): Uint8Array {
  if (masterKey.length < KEY_LENGTH) {
    throw new RangeError(`Master key must be at least ${KEY_LENGTH} bytes`);
  }
  if (purpose.length === 0) {
    throw new RangeError('Purpose must not be empty');
  }
  return hkdf(sha256, masterKey, undefined, utf8ToBytes(`personal-web-hub:${purpose}`), length);
}
