import {
  IDENTITY_ASSERTION_AUDIENCE,
  IDENTITY_ASSERTION_ISSUER,
  IDENTITY_ASSERTION_TTL_SECONDS,
  IdentityAssertionClaimsSchema,
  SERVICE_TOKEN_TTL_SECONDS,
  ServiceTokenClaimsSchema,
  TOKEN_ALGORITHM,
  TOKEN_CLOCK_TOLERANCE_SECONDS,
  type IdentityAssertionClaims,
  type ServiceTokenClaims,
} from '@hub/contracts';
import { decodeJwt, jwtVerify, type CryptoKey, type JWK } from 'jose';
import { importPublicKey } from './keys.js';

export class TokenVerificationError extends Error {
  constructor(reason: string) {
    super(`Token rejected: ${reason}`);
    this.name = 'TokenVerificationError';
  }
}

/** Verifies identity assertions (from auth) and service tokens (from trusted services). */
export class TokenVerifier {
  private constructor(
    readonly service: string,
    private readonly keys: ReadonlyMap<string, CryptoKey>,
  ) {}

  /** @param trusted public JWKs by issuer service name. */
  static async create(service: string, trusted: Record<string, JWK>): Promise<TokenVerifier> {
    const entries = await Promise.all(
      Object.entries(trusted).map(
        async ([issuer, jwk]) => [issuer, await importPublicKey(jwk)] as const,
      ),
    );
    return new TokenVerifier(service, new Map(entries));
  }

  private keyFor(token: string): { issuer: string; key: CryptoKey } {
    let issuer: unknown;
    try {
      issuer = decodeJwt(token).iss;
    } catch {
      throw new TokenVerificationError('malformed');
    }
    const key = typeof issuer === 'string' ? this.keys.get(issuer) : undefined;
    if (typeof issuer !== 'string' || !key) {
      throw new TokenVerificationError('untrusted issuer');
    }
    return { issuer, key };
  }

  private async verify(
    token: string,
    key: CryptoKey,
    issuer: string,
    audience: string,
    maxAge: number,
  ) {
    try {
      const { payload } = await jwtVerify(token, key, {
        algorithms: [TOKEN_ALGORITHM],
        issuer,
        audience,
        clockTolerance: TOKEN_CLOCK_TOLERANCE_SECONDS,
        maxTokenAge: maxAge + TOKEN_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['exp', 'iat', 'jti', 'sub'],
      });
      return payload;
    } catch (error) {
      throw new TokenVerificationError(error instanceof Error ? error.message : 'invalid');
    }
  }

  /** Verifies a service token addressed to this service. */
  async verifyServiceToken(token: string): Promise<ServiceTokenClaims> {
    const { issuer, key } = this.keyFor(token);
    if (issuer === this.service) {
      throw new TokenVerificationError('a service cannot call itself with a token');
    }
    const payload = await this.verify(token, key, issuer, this.service, SERVICE_TOKEN_TTL_SECONDS);
    const claims = ServiceTokenClaimsSchema.safeParse(payload);
    if (!claims.success || claims.data.sub !== claims.data.iss) {
      throw new TokenVerificationError('unexpected claims');
    }
    return claims.data;
  }

  /** Verifies the identity assertion that ForwardAuth passed in `X-Hub-Identity`. */
  async verifyIdentityAssertion(token: string): Promise<IdentityAssertionClaims> {
    const { issuer, key } = this.keyFor(token);
    if (issuer !== IDENTITY_ASSERTION_ISSUER) {
      throw new TokenVerificationError('identity assertions come only from auth');
    }
    const payload = await this.verify(
      token,
      key,
      IDENTITY_ASSERTION_ISSUER,
      IDENTITY_ASSERTION_AUDIENCE,
      IDENTITY_ASSERTION_TTL_SECONDS,
    );
    const claims = IdentityAssertionClaimsSchema.safeParse(payload);
    if (!claims.success) {
      throw new TokenVerificationError('unexpected claims');
    }
    return claims.data;
  }
}
