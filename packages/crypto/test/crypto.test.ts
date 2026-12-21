import { describe, expect, it } from 'vitest';
import {
  bytesEqual,
  decrypt,
  decryptText,
  DecryptionError,
  deriveKeyFromPassphrase,
  deriveSubkey,
  encrypt,
  encryptText,
  fromBase64Url,
  generateKey,
  generateSalt,
  KEY_LENGTH,
  NONCE_LENGTH,
  TAG_LENGTH,
  toBase64Url,
  utf8ToBytes,
} from '../src/index.js';

const WEAK = { params: { memoryKiB: 64, iterations: 1, parallelism: 1 }, allowWeakParams: true };

describe('XChaCha20-Poly1305', () => {
  it('round-trips and uses a fresh nonce each time', () => {
    const key = generateKey();
    const plaintext = utf8ToBytes('synthetic note: buy milk');
    const first = encrypt(key, plaintext);
    const second = encrypt(key, plaintext);
    expect(first.length).toBe(1 + NONCE_LENGTH + plaintext.length + TAG_LENGTH);
    expect(bytesEqual(first, second)).toBe(false);
    expect(bytesEqual(decrypt(key, first), plaintext)).toBe(true);
  });

  it('fails with a wrong key, wrong aad or tampered data', () => {
    const key = generateKey();
    const sealed = encrypt(key, utf8ToBytes('hello'), utf8ToBytes('records:note:1'));
    expect(() => decrypt(generateKey(), sealed, utf8ToBytes('records:note:1'))).toThrow(
      DecryptionError,
    );
    expect(() => decrypt(key, sealed, utf8ToBytes('records:note:2'))).toThrow(DecryptionError);
    const tampered = sealed.slice();
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => decrypt(key, tampered, utf8ToBytes('records:note:1'))).toThrow(DecryptionError);
    const relabelled = sealed.slice();
    relabelled[0] = 0x02;
    expect(() => decrypt(key, relabelled, utf8ToBytes('records:note:1'))).toThrow(DecryptionError);
    expect(() => decrypt(key, sealed.subarray(0, 10))).toThrow(DecryptionError);
  });

  it('rejects keys of the wrong size', () => {
    expect(() => encrypt(new Uint8Array(16), new Uint8Array(1))).toThrow(TypeError);
  });

  it('encrypts text to base64url', () => {
    const key = generateKey();
    const sealed = encryptText(key, 'Привет, 🌍', 'aad');
    expect(sealed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decryptText(key, sealed, 'aad')).toBe('Привет, 🌍');
    expect(() => decryptText(key, sealed)).toThrow(DecryptionError);
    expect(() => decryptText(key, 'not base64!')).toThrow(DecryptionError);
  });
});

describe('key derivation', () => {
  it('Argon2id is deterministic for the same salt and differs for another salt', async () => {
    const salt = generateSalt();
    const a = await deriveKeyFromPassphrase('correct horse battery staple', salt, WEAK);
    const b = await deriveKeyFromPassphrase('correct horse battery staple', salt, WEAK);
    const c = await deriveKeyFromPassphrase('correct horse battery staple', generateSalt(), WEAK);
    expect(a.length).toBe(KEY_LENGTH);
    expect(bytesEqual(a, b)).toBe(true);
    expect(bytesEqual(a, c)).toBe(false);
  });

  it('changes the key when a cost parameter changes', async () => {
    const salt = new Uint8Array(16).fill(2);
    const base = await deriveKeyFromPassphrase('password', salt, WEAK);
    const moreIterations = await deriveKeyFromPassphrase('password', salt, {
      ...WEAK,
      params: { ...WEAK.params, iterations: 2 },
    });
    expect(bytesEqual(base, moreIterations)).toBe(false);
  });

  it('refuses weak params, short salts and empty passphrases', async () => {
    await expect(
      deriveKeyFromPassphrase('x', generateSalt(), { params: WEAK.params }),
    ).rejects.toThrow(RangeError);
    await expect(deriveKeyFromPassphrase('x', new Uint8Array(8), WEAK)).rejects.toThrow(RangeError);
    await expect(deriveKeyFromPassphrase('', generateSalt(), WEAK)).rejects.toThrow(RangeError);
  });

  it('HKDF subkeys are independent per purpose', () => {
    const master = generateKey();
    const a = deriveSubkey(master, 'sqlite:records');
    const b = deriveSubkey(master, 'sqlite:outbox');
    expect(a.length).toBe(KEY_LENGTH);
    expect(bytesEqual(a, b)).toBe(false);
    expect(bytesEqual(a, deriveSubkey(master, 'sqlite:records'))).toBe(true);
    expect(() => deriveSubkey(new Uint8Array(8), 'x')).toThrow(RangeError);
  });

  it('HKDF matches RFC 5869 test case 1 through noble', async () => {
    const { hkdf } = await import('@noble/hashes/hkdf.js');
    const { sha256 } = await import('@noble/hashes/sha2.js');
    const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (b) => parseInt(b, 16));
    const okm = hkdf(
      sha256,
      hex('0b'.repeat(22)),
      hex('000102030405060708090a0b0c'),
      hex('f0f1f2f3f4f5f6f7f8f9'),
      42,
    );
    expect(Buffer.from(okm).toString('hex')).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    );
  });
});

describe('base64url', () => {
  it('round-trips arbitrary bytes', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(bytesEqual(fromBase64Url(toBase64Url(bytes)), bytes)).toBe(true);
    expect(toBase64Url(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
  });
});
