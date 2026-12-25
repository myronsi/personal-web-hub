import { HEADERS } from '@hub/contracts';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_ROUTES,
  LoginRequestSchema,
  REFRESH_COOKIE_NAME,
  TotpConfirmRequestSchema,
  type LoginRequest,
  type SessionResponse,
  type TotpConfirmRequest,
  type TotpEnrolmentResponse,
} from '@hub/contracts/api/auth';
import { ProblemError, Public, TokenIssuer, ZodValidationPipe as Zod } from '@hub/service-kit';
import { Body, Controller, Get, Headers, HttpCode, Inject, Post, Res } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { AccessTokens } from './access-token.js';
import { AuthStore, SignInLocked, type NewSession } from './auth.store.js';
import { base32, otpauthUri } from './totp.js';

export const REFRESH_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;

export const refreshCookie = (deviceToken: string): string =>
  `${REFRESH_COOKIE_NAME}=${deviceToken}; HttpOnly; Secure; SameSite=Strict; ` +
  `Path=${AUTH_ROUTES.refresh.path}; Max-Age=${REFRESH_COOKIE_MAX_AGE_SECONDS}`;

async function withRetryAfter<T>(attempt: Promise<T>, response: ServerResponse): Promise<T> {
  try {
    return await attempt;
  } catch (error) {
    if (error instanceof SignInLocked) {
      response.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
    throw error;
  }
}

@Controller('v1/auth')
@Public()
export class AuthController {
  constructor(
    @Inject(AuthStore) private readonly store: AuthStore,
    @Inject(AccessTokens) private readonly tokens: AccessTokens,
    @Inject(TokenIssuer) private readonly issuer: TokenIssuer,
  ) {}

  @Post('totp/enrol')
  @HttpCode(201)
  async enrol(): Promise<TotpEnrolmentResponse> {
    const { id, secret, expiresAt } = await this.store.startEnrolment();
    return {
      enrolmentId: id,
      secret: base32(secret),
      otpauthUri: otpauthUri(secret),
      expiresAt: expiresAt.toISOString(),
    };
  }

  @Post('totp/confirm')
  @HttpCode(200)
  async confirm(
    @Body(new Zod(TotpConfirmRequestSchema)) body: TotpConfirmRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<SessionResponse> {
    const session = this.store.confirmEnrolment(body.enrolmentId, body.code, body.device);
    return this.respond(await withRetryAfter(session, response), response);
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new Zod(LoginRequestSchema)) body: LoginRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<SessionResponse> {
    const session = this.store.login(body.code, body.device);
    return this.respond(await withRetryAfter(session, response), response);
  }

  @Get('verify')
  async verify(
    @Headers(HEADERS.authorization) authorization: string | undefined,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<void> {
    const token = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(authorization ?? '')?.[1];
    const identity = token === undefined ? undefined : await this.tokens.verify(token);
    if (!identity) {
      throw ProblemError.unauthenticated('Invalid or expired access token');
    }
    response.setHeader(HEADERS.userId, identity.userId);
    response.setHeader(HEADERS.deviceId, identity.deviceId);
    response.setHeader(HEADERS.identity, await this.issuer.issueIdentityAssertion(identity));
  }

  private async respond(session: NewSession, response: ServerResponse): Promise<SessionResponse> {
    response.setHeader('Set-Cookie', refreshCookie(session.deviceToken));
    return {
      accessToken: await this.tokens.issue(session),
      tokenType: 'Bearer',
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      userId: session.userId,
      deviceId: session.deviceId,
      deviceToken: session.deviceToken,
    };
  }
}
