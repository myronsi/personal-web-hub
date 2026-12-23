import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenIssuer, TokenVerificationError, TokenVerifier } from '../src/index.js';
import { createTestKeys } from '../src/testing/index.js';

const { pairs, trusted } = await createTestKeys(['auth', 'ai', 'records', 'notifications']);
const issuer = (service: string) => TokenIssuer.create(service, pairs[service]!.privateJwk);
const verifier = (service: string) => TokenVerifier.create(service, trusted);

afterEach(() => {
  vi.useRealTimers();
});

describe('service tokens', () => {
  it('are verified by the audience service with scopes and acting user', async () => {
    const token = await (
      await issuer('ai')
    ).issueServiceToken({
      audience: 'records',
      scopes: ['records:write', 'records:tool.create_record'],
      actingUserId: 'user-1',
    });
    const claims = await (await verifier('records')).verifyServiceToken(token);
    expect(claims).toMatchObject({
      iss: 'ai',
      sub: 'ai',
      aud: 'records',
      kind: 'service',
      act: { sub: 'user-1' },
    });
    expect(claims.scope).toBe('records:write records:tool.create_record');
  });

  it('are rejected by another audience', async () => {
    const token = await (await issuer('ai')).issueServiceToken({ audience: 'records' });
    await expect((await verifier('notifications')).verifyServiceToken(token)).rejects.toThrow(
      TokenVerificationError,
    );
  });

  it('are rejected from an untrusted issuer or a wrong key', async () => {
    const { pairs: other } = await createTestKeys(['ai']);
    const forged = await (
      await TokenIssuer.create('ai', other.ai!.privateJwk)
    ).issueServiceToken({ audience: 'records' });
    await expect((await verifier('records')).verifyServiceToken(forged)).rejects.toThrow(
      TokenVerificationError,
    );
    const stranger = await (
      await TokenIssuer.create('storage', other.ai!.privateJwk)
    ).issueServiceToken({ audience: 'records' });
    await expect((await verifier('records')).verifyServiceToken(stranger)).rejects.toThrow(
      /untrusted issuer/,
    );
  });

  it('expire after their short lifetime', async () => {
    const token = await (await issuer('ai')).issueServiceToken({ audience: 'records' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120_000);
    await expect((await verifier('records')).verifyServiceToken(token)).rejects.toThrow(
      TokenVerificationError,
    );
  });

  it('reject malformed tokens and invalid scopes', async () => {
    await expect((await verifier('records')).verifyServiceToken('not.a.jwt')).rejects.toThrow(
      TokenVerificationError,
    );
    await expect(
      (await issuer('ai')).issueServiceToken({ audience: 'records', scopes: ['WRITE'] }),
    ).rejects.toThrow(/Invalid scope/);
  });

  it('cannot be used by a service to call itself', async () => {
    const token = await (await issuer('records')).issueServiceToken({ audience: 'records' });
    await expect((await verifier('records')).verifyServiceToken(token)).rejects.toThrow(/itself/);
  });
});

describe('identity assertions', () => {
  it('are issued only by auth and verified by any service', async () => {
    const token = await (
      await issuer('auth')
    ).issueIdentityAssertion({ userId: 'user-1', deviceId: 'device-7' });
    const claims = await (await verifier('records')).verifyIdentityAssertion(token);
    expect(claims).toMatchObject({
      iss: 'auth',
      aud: 'hub',
      kind: 'user',
      sub: 'user-1',
      did: 'device-7',
    });
    await expect((await issuer('ai')).issueIdentityAssertion({ userId: 'user-1' })).rejects.toThrow(
      /Only the auth/,
    );
  });

  it('are not interchangeable with service tokens', async () => {
    const assertion = await (await issuer('auth')).issueIdentityAssertion({ userId: 'user-1' });
    await expect((await verifier('records')).verifyServiceToken(assertion)).rejects.toThrow(
      TokenVerificationError,
    );
    const serviceToken = await (await issuer('ai')).issueServiceToken({ audience: 'records' });
    await expect((await verifier('records')).verifyIdentityAssertion(serviceToken)).rejects.toThrow(
      TokenVerificationError,
    );
  });
});
