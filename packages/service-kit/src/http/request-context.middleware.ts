import { HEADERS, PATHS } from '@hub/contracts';
import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  resolveRequestId,
  resolveTraceparent,
  runWithRequestContext,
} from '../context/request-context.js';
import type { Logger } from '../logging/logger.js';
import { LOGGER } from '../nest/tokens.js';

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const requestId = resolveRequestId(request.headers[HEADERS.requestId]);
    const traceparent = resolveTraceparent(request.headers[HEADERS.traceparent]);
    response.setHeader(HEADERS.requestId, requestId);
    const started = process.hrtime.bigint();

    runWithRequestContext({ requestId, traceparent }, () => {
      response.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
        const level =
          request.path === PATHS.healthz
            ? 'debug'
            : response.statusCode >= 500
              ? 'error'
              : response.statusCode >= 400
                ? 'warn'
                : 'info';
        this.logger[level](
          {
            method: request.method,
            path: request.path,
            status: response.statusCode,
            durationMs: Math.round(durationMs),
          },
          'request completed',
        );
      });
      next();
    });
  }
}
