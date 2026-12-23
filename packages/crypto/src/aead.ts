import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import {
  bytesToUtf8,
  concatBytes,
  fromBase64Url,
  randomBytes,
  toBase64Url,
  utf8ToBytes,
} from './bytes.js';
import { DecryptionError } from './errors.js';

export const KEY_LENGTH = 32;
export const NONCE_LENGTH = 24;
export const TAG_LENGTH = 16;

export const FORMAT_XCHACHA20_POLY1305_V1 = 0x01;

const HEADER_LENGTH = 1 + NONCE_LENGTH;
const EMPTY = new Uint8Array(0);

export function generateKey(): Uint8Array {
  return randomBytes(KEY_LENGTH);
}

function assertKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length !== KEY_LENGTH) {
    throw new TypeError(`Key must be a Uint8Array of ${KEY_LENGTH} bytes`);
  }
}

function associatedData(format: number, aad: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(format), aad);
}

export function encrypt(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array = EMPTY,
): Uint8Array {
  assertKey(key);
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = xchacha20poly1305(key, nonce, associatedData(FORMAT_XCHACHA20_POLY1305_V1, aad));
  return concatBytes(Uint8Array.of(FORMAT_XCHACHA20_POLY1305_V1), nonce, cipher.encrypt(plaintext));
}

export function decrypt(key: Uint8Array, sealed: Uint8Array, aad: Uint8Array = EMPTY): Uint8Array {
  assertKey(key);
  if (sealed.length < HEADER_LENGTH + TAG_LENGTH || sealed[0] !== FORMAT_XCHACHA20_POLY1305_V1) {
    throw new DecryptionError('Unsupported or truncated ciphertext');
  }
  const nonce = sealed.subarray(1, HEADER_LENGTH);
  const body = sealed.subarray(HEADER_LENGTH);
  try {
    return xchacha20poly1305(key, nonce, associatedData(FORMAT_XCHACHA20_POLY1305_V1, aad)).decrypt(
      body,
    );
  } catch {
    throw new DecryptionError();
  }
}

export function encryptText(key: Uint8Array, text: string, aad?: string): string {
  return toBase64Url(encrypt(key, utf8ToBytes(text), aad === undefined ? EMPTY : utf8ToBytes(aad)));
}

export function decryptText(key: Uint8Array, sealed: string, aad?: string): string {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(sealed);
  } catch {
    throw new DecryptionError('Ciphertext is not base64url');
  }
  return bytesToUtf8(decrypt(key, bytes, aad === undefined ? EMPTY : utf8ToBytes(aad)));
}
