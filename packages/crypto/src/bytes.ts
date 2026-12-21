import { bytesToUtf8, equalBytes, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';

export { bytesToUtf8, utf8ToBytes, randomBytes };

/** Constant-time comparison. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return equalBytes(a, b);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/** base64url without padding (RFC 4648 §5); works in Node and in WebViews. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) {
    throw new TypeError('Invalid base64url');
  }
  const base64 = text.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Overwrites a buffer with zeros once a key is no longer needed (best effort in JS). */
export function wipe(bytes: Uint8Array): void {
  bytes.fill(0);
}
