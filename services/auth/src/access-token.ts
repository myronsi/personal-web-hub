import { randomUUID } from 'node:crypto';
import { IDENTITY_ASSERTION_ISSUER, TOKEN_ALGORITHM } from '@hub/contracts';
import { ACCESS_TOKEN_TTL_SECONDS } from '@hub/contracts/api/auth';
import { importPrivateKey, type ServiceConfig } from '@hub/service-kit';
import { SignJWT, type CryptoKey } from 'jose';

export const ACCESS_TOKEN_AUDIENCE = 'hub-access';

export interface Identity {
  userId: string;
  deviceId: string;
}

export class AccessTokens {
  private constructor(private readonly privateKey: CryptoKey) {}

  static async create(keys: ServiceConfig['keys']): Promise<AccessTokens> {
    return new AccessTokens(await importPrivateKey(keys.privateJwk));
  }

  issue({ userId, deviceId }: Identity): Promise<string> {
    return new SignJWT({ kind: 'access', did: deviceId })
      .setProtectedHeader({ alg: TOKEN_ALGORITHM, kid: IDENTITY_ASSERTION_ISSUER, typ: 'at+jwt' })
      .setIssuer(IDENTITY_ASSERTION_ISSUER)
      .setSubject(userId)
      .setAudience(ACCESS_TOKEN_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .setJti(randomUUID())
      .sign(this.privateKey);
  }
}
