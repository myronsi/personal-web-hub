import {
  HEADERS,
  PROBLEM_CONTENT_TYPE,
  PROBLEM_TYPES,
  problem,
  type ProblemDetails,
} from '@hub/contracts';
import {
  Catch,
  HttpException,
  Inject,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { getRequestContext, resolveRequestId } from '../context/request-context.js';
import { DatabaseUnavailableError } from '../db/errors.js';
import type { Logger } from '../logging/logger.js';
import { LOGGER } from '../nest/tokens.js';
import { ProblemError } from './problem-error.js';

const STATUS_TYPES: Record<number, string> = {
  400: PROBLEM_TYPES.validation,
  401: PROBLEM_TYPES.unauthenticated,
  403: PROBLEM_TYPES.forbidden,
  404: PROBLEM_TYPES.notFound,
  409: PROBLEM_TYPES.conflict,
  429: PROBLEM_TYPES.rateLimited,
};

const WRITE_MAY_APPLY =
  'The change may or may not have been saved. Read the record before retrying.';

export function toProblem(error: unknown): { problem: ProblemDetails; unexpected: boolean } {
  if (error instanceof ProblemError) {
    return { problem: { ...error.problem }, unexpected: false };
  }
  if (error instanceof DatabaseUnavailableError) {
    const detail = error.writeMayApply ? { detail: WRITE_MAY_APPLY } : {};
    return {
      problem: problem(503, { type: PROBLEM_TYPES.unavailable, ...detail }),
      unexpected: false,
    };
  }
  if (error instanceof HttpException) {
    const status = error.getStatus();
    if (status >= 500) {
      return { problem: problem(status, { type: PROBLEM_TYPES.internal }), unexpected: true };
    }
    const response = error.getResponse();
    const message =
      typeof response === 'object' && 'message' in response ? response.message : response;
    const detail = Array.isArray(message)
      ? message.join('; ')
      : typeof message === 'string'
        ? message
        : undefined;
    return {
      problem: problem(status, {
        type: STATUS_TYPES[status] ?? PROBLEM_TYPES.blank,
        ...(detail ? { detail } : {}),
      }),
      unexpected: false,
    };
  }
  return { problem: problem(500, { type: PROBLEM_TYPES.internal }), unexpected: true };
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  catch(error: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      throw error;
    }
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const { problem: body, unexpected } = toProblem(error);

    const requestId =
      getRequestContext()?.requestId ?? resolveRequestId(request.headers[HEADERS.requestId]);
    body.requestId = requestId;
    body.instance ??= request.path;

    if (unexpected) {
      this.logger.error({ err: error, status: body.status }, 'unhandled error');
    } else if (body.status >= 500 && !(error instanceof DatabaseUnavailableError)) {
      this.logger.error({ status: body.status, type: body.type }, 'request failed');
    }

    if (response.headersSent) {
      return;
    }
    response.setHeader(HEADERS.requestId, requestId);
    response.status(body.status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(body));
  }
}
