export const TRACEPARENT_PATTERN = /^00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}$/;

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function isTraceparent(value: string): boolean {
  return TRACEPARENT_PATTERN.test(value);
}

export function newTraceparent(): string {
  return `00-${randomHex(16)}-${randomHex(8)}-01`;
}

export function childTraceparent(parent: string): string {
  if (!isTraceparent(parent)) {
    return newTraceparent();
  }
  const [, traceId = '', , flags = '01'] = parent.split('-');
  return `00-${traceId}-${randomHex(8)}-${flags}`;
}
