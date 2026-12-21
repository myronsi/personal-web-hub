import { HEADERS } from '@hub/contracts';
import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getRequestContext } from '../context/request-context.js';
import type { Logger } from '../logging/logger.js';
import { LOGGER } from '../nest/tokens.js';
import { ProblemError } from '../problem/problem-error.js';
import {
  ALLOWED_PRINCIPALS,
  IS_PUBLIC,
  REQUIRED_SCOPES,
  type RequestWithPrincipal,
} from './decorators.js';
import type { Principal } from './principal.js';
import { TokenVerificationError, TokenVerifier } from './token-verifier.js';

function header(request: RequestWithPrincipal, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Global guard of every service (ADR 031).
 * - `Authorization: Bearer <service JWT>` → an internal call; the token must be signed by a
 *   trusted service and addressed to this one.
 * - otherwise the request must come through Traefik ForwardAuth: `X-Hub-Identity` (signed by
 *   auth) must be valid and match `X-Hub-User-Id` / `X-Hub-Device-Id`.
 * Nothing else (cookies, query, body) is ever trusted for identity.
 */
@Injectable()
export class HubAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenVerifier) private readonly verifier: TokenVerifier,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, targets)) {
      return true;
    }
    const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const principal = await this.authenticate(request);

    const allowed = this.reflector.getAllAndOverride<Principal['kind'][] | undefined>(
      ALLOWED_PRINCIPALS,
      targets,
    ) ?? ['user'];
    if (!allowed.includes(principal.kind)) {
      throw ProblemError.forbidden(`This endpoint does not accept ${principal.kind} callers`);
    }
    const scopes =
      this.reflector.getAllAndOverride<string[] | undefined>(REQUIRED_SCOPES, targets) ?? [];
    if (
      principal.kind === 'service' &&
      !scopes.every((scope) => principal.scopes.includes(scope))
    ) {
      throw ProblemError.forbidden(`Missing scope: ${scopes.join(' ')}`);
    }

    request.principal = principal;
    const requestContext = getRequestContext();
    if (requestContext) {
      requestContext.principal = principal;
    }
    return true;
  }

  private async authenticate(request: RequestWithPrincipal): Promise<Principal> {
    const authorization = header(request, HEADERS.authorization);
    try {
      if (authorization !== undefined) {
        const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(authorization);
        if (!match?.[1]) {
          throw ProblemError.unauthenticated('Malformed Authorization header');
        }
        const claims = await this.verifier.verifyServiceToken(match[1]);
        return {
          kind: 'service',
          service: claims.iss,
          scopes: claims.scope ? claims.scope.split(' ') : [],
          ...(claims.act ? { actingUserId: claims.act.sub } : {}),
        };
      }

      const assertion = header(request, HEADERS.identity);
      const userId = header(request, HEADERS.userId);
      if (assertion === undefined || userId === undefined) {
        throw ProblemError.unauthenticated();
      }
      const claims = await this.verifier.verifyIdentityAssertion(assertion);
      const deviceId = header(request, HEADERS.deviceId);
      if (claims.sub !== userId || claims.did !== deviceId) {
        throw ProblemError.unauthenticated('Identity headers do not match the assertion');
      }
      return { kind: 'user', userId: claims.sub, ...(claims.did ? { deviceId: claims.did } : {}) };
    } catch (error) {
      if (error instanceof TokenVerificationError) {
        // The reason stays in the server log; the caller learns only that it failed.
        this.logger.warn({ reason: error.message, path: request.path }, 'credentials rejected');
        throw ProblemError.unauthenticated('Invalid or expired credentials');
      }
      throw error;
    }
  }
}
