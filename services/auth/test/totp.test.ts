import { describe, expect, it } from 'vitest';
import { loadTotpKey } from '../src/totp-key.js';
import { base32, hotp, matchTotp, newTotpSecret, otpauthUri } from '../src/totp.js';

const rfcKey = Buffer.from('12345678901234567890');

describe('TOTP', () => {
  it('computes the RFC 4226 HOTP values', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314'];
    expect(expected.map((_, counter) => hotp(rfcKey, counter))).toEqual(expected);
  });

  it('accepts the RFC 6238 SHA-1 codes in their 30 second step, cut to 6 digits', () => {
    for (const [time, code] of [
      [59, '287082'],
      [1111111109, '081804'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ] as const) {
      expect(matchTotp(rfcKey, code, time, 0)).toBe(Math.floor(time / 30));
    }
  });

  it('accepts one step of clock drift and refuses two', () => {
    const now = 1234567890;
    const step = Math.floor(now / 30);
    expect(matchTotp(rfcKey, hotp(rfcKey, step - 1), now, 0)).toBe(step - 1);
    expect(matchTotp(rfcKey, hotp(rfcKey, step + 1), now, 0)).toBe(step + 1);
    expect(matchTotp(rfcKey, hotp(rfcKey, step - 2), now, 0)).toBeUndefined();
    expect(matchTotp(rfcKey, hotp(rfcKey, step + 2), now, 0)).toBeUndefined();
  });

  it('accepts a code only once', () => {
    const now = 1234567890;
    const step = Math.floor(now / 30);
    expect(matchTotp(rfcKey, hotp(rfcKey, step), now, step)).toBeUndefined();
    expect(matchTotp(rfcKey, hotp(rfcKey, step + 1), now, step)).toBe(step + 1);
  });

  it('makes 20 byte secrets shown as 32 base32 characters in the otpauth URI', () => {
    const secret = newTotpSecret();
    expect(secret).toHaveLength(20);
    expect(base32(secret)).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    const uri = new URL(otpauthUri(secret));
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.searchParams.get('secret')).toBe(base32(secret));
    expect(uri.searchParams.get('period')).toBe('30');
  });
});

describe('AUTH_TOTP_KEY', () => {
  const valid = Buffer.alloc(32, 7).toString('base64url');

  it('is 32 bytes of base64url', () => {
    expect(loadTotpKey({ AUTH_TOTP_KEY: valid })).toHaveLength(32);
  });

  it('stops the start when missing, too short, too long or not base64url', () => {
    for (const value of [
      undefined,
      '',
      Buffer.alloc(31).toString('base64url'),
      Buffer.alloc(33).toString('base64url'),
      `${valid.slice(0, -1)}+`,
    ]) {
      expect(() => loadTotpKey({ AUTH_TOTP_KEY: value })).toThrow(/AUTH_TOTP_KEY/);
    }
  });
});
