import { randomUUID } from 'node:crypto';
import {
  IDENTITY_ASSERTION_AUDIENCE,
  IDENTITY_ASSERTION_ISSUER,
  IDENTITY_ASSERTION_TTL_SECONDS,
  SCOPE_PATTERN,
  SERVICE_TOKEN_TTL_SECONDS,
  TOKEN_ALGORITHM,
} from '@hub/contracts';
import { SignJWT, type CryptoKey, type JWK } from 'jose';
import { importPrivateKey } from './keys.js';

export interface ServiceTokenRequest {
  /** Target service, e.g. `records`. */
  audience: string;
  /** Scopes `<service>:<permission>`; keep them as narrow as the call needs. */
  scopes?: readonly string[];
  /** The user on whose behalf the call is made. */
  actingUserId?: string;
  ttlSeconds?: number;
}

export interface IdentityAssertionRequest {
  userId: string;
  deviceId?: string;
}

/** Signs short-lived EdDSA tokens with this service's private key. */
export class TokenIssuer {
  private constructor(
    readonly service: string,
    private readonly key: CryptoKey,
  ) {}

  static async create(service: string, privateJwk: JWK): Promise<TokenIssuer> {
    return new TokenIssuer(service, await importPrivateKey(privateJwk));
  }

  /** Token for an internal call to another service (`Authorization: Bearer`). */
  async issueServiceToken(request: ServiceTokenRequest): Promise<string> {
    const scopes = request.scopes ?? [];
    for (const scope of scopes) {
      if (!SCOPE_PATTERN.test(scope)) {
        throw new Error(`Invalid scope "${scope}"`);
      }
    }
    const ttl = Math.min(
      request.ttlSeconds ?? SERVICE_TOKEN_TTL_SECONDS,
      SERVICE_TOKEN_TTL_SECONDS,
    );
    const jwt = new SignJWT({
      kind: 'service',
      ...(scopes.length > 0 ? { scope: scopes.join(' ') } : {}),
      ...(request.actingUserId ? { act: { sub: request.actingUserId } } : {}),
    })
      .setProtectedHeader({ alg: TOKEN_ALGORITHM, kid: this.service, typ: 'JWT' })
      .setIssuer(this.service)
      .setSubject(this.service)
      .setAudience(request.audience)
      .setIssuedAt()
      .setExpirationTime(`${ttl}s`)
      .setJti(randomUUID());
    return jwt.sign(this.key);
  }

  /**
   * Identity assertion that auth returns from `/v1/auth/verify` in `X-Hub-Identity`.
   * Only the auth service may issue it.
   */
  async issueIdentityAssertion(request: IdentityAssertionRequest): Promise<string> {
    if (this.service !== IDENTITY_ASSERTION_ISSUER) {
      throw new Error('Only the auth service issues identity assertions');
    }
    return new SignJWT({ kind: 'user', ...(request.deviceId ? { did: request.deviceId } : {}) })
      .setProtectedHeader({ alg: TOKEN_ALGORITHM, kid: this.service, typ: 'JWT' })
      .setIssuer(IDENTITY_ASSERTION_ISSUER)
      .setSubject(request.userId)
      .setAudience(IDENTITY_ASSERTION_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${IDENTITY_ASSERTION_TTL_SECONDS}s`)
      .setJti(randomUUID())
      .sign(this.key);
  }
}
