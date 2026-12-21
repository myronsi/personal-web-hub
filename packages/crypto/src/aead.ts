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

/** Key length of XChaCha20-Poly1305: 256 bits. */
export const KEY_LENGTH = 32;
/** XChaCha20 nonce: 192 bits, safe to pick at random for every message. */
export const NONCE_LENGTH = 24;
export const TAG_LENGTH = 16;

/** First byte of every sealed blob. A new algorithm or layout gets a new value. */
export const FORMAT_XCHACHA20_POLY1305_V1 = 0x01;

const HEADER_LENGTH = 1 + NONCE_LENGTH;
const EMPTY = new Uint8Array(0);

/** A new random 256-bit data key. Keep it in the OS keystore, never next to the data. */
export function generateKey(): Uint8Array {
  return randomBytes(KEY_LENGTH);
}

function assertKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length !== KEY_LENGTH) {
    throw new TypeError(`Key must be a Uint8Array of ${KEY_LENGTH} bytes`);
  }
}

// The format byte is part of the authenticated data, so a blob cannot be relabelled.
function associatedData(format: number, aad: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(format), aad);
}

/**
 * Encrypts and authenticates `plaintext`. Output layout:
 * `format (1 byte) | nonce (24 bytes) | ciphertext | tag (16 bytes)`.
 * `aad` (associated data, e.g. a record id) is authenticated but not stored:
 * pass the same value to `decrypt`.
 */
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

/** Decrypts a blob from `encrypt`. Throws `DecryptionError` if anything does not match. */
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

/** Encrypts a UTF-8 string into base64url text, for storing in a TEXT column. */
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
