import { randomUUID } from 'node:crypto';
import {
  IDENTITY_ASSERTION_ISSUER,
  TOKEN_ALGORITHM,
  TOKEN_CLOCK_TOLERANCE_SECONDS,
} from '@hub/contracts';
import { ACCESS_TOKEN_TTL_SECONDS } from '@hub/contracts/api/auth';
import { importPrivateKey, importPublicKey, type ServiceConfig } from '@hub/service-kit';
import { jwtVerify, SignJWT, type CryptoKey } from 'jose';
import { z } from 'zod';

export const ACCESS_TOKEN_AUDIENCE = 'hub-access';

const id = z.string().min(1).max(128);
const numericDate = z.number().int().nonnegative();

const AccessClaimsSchema = z.strictObject({
  iss: z.literal(IDENTITY_ASSERTION_ISSUER),
  aud: z.literal(ACCESS_TOKEN_AUDIENCE),
  kind: z.literal('access'),
  sub: id,
  did: id,
  iat: numericDate,
  exp: numericDate,
  jti: id,
});

export interface Identity {
  userId: string;
  deviceId: string;
}

export class AccessTokens {
  private constructor(
    private readonly privateKey: CryptoKey,
    private readonly publicKey: CryptoKey,
  ) {}

  static async create(keys: ServiceConfig['keys']): Promise<AccessTokens> {
    const own = keys.trusted[IDENTITY_ASSERTION_ISSUER];
    if (!own) {
      throw new Error('HUB_TRUSTED_JWKS must hold the public key of auth');
    }
    return new AccessTokens(await importPrivateKey(keys.privateJwk), await importPublicKey(own));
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

  async verify(token: string): Promise<Identity | undefined> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        algorithms: [TOKEN_ALGORITHM],
        issuer: IDENTITY_ASSERTION_ISSUER,
        audience: ACCESS_TOKEN_AUDIENCE,
        typ: 'at+jwt',
        clockTolerance: TOKEN_CLOCK_TOLERANCE_SECONDS,
        maxTokenAge: ACCESS_TOKEN_TTL_SECONDS + TOKEN_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['exp', 'iat', 'jti', 'sub'],
      });
      const claims = AccessClaimsSchema.safeParse(payload);
      return claims.success ? { userId: claims.data.sub, deviceId: claims.data.did } : undefined;
    } catch {
      return undefined;
    }
  }
}
