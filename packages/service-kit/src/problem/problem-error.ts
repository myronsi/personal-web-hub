import { problem, PROBLEM_TYPES, type ProblemDetails, type ProblemInit } from '@hub/contracts';

/** Throw from anywhere in a handler; the filter answers with this problem document. */
export class ProblemError extends Error {
  readonly problem: ProblemDetails;

  constructor(status: number, init: ProblemInit = {}) {
    const value = problem(status, init);
    super(value.detail ?? value.title);
    this.name = 'ProblemError';
    this.problem = value;
  }

  get status(): number {
    return this.problem.status;
  }

  static badRequest(detail: string, init: ProblemInit = {}): ProblemError {
    return new ProblemError(400, { type: PROBLEM_TYPES.validation, detail, ...init });
  }
  static unauthenticated(detail = 'Authentication required'): ProblemError {
    return new ProblemError(401, { type: PROBLEM_TYPES.unauthenticated, detail });
  }
  static forbidden(detail = 'Not allowed'): ProblemError {
    return new ProblemError(403, { type: PROBLEM_TYPES.forbidden, detail });
  }
  static notFound(detail = 'Not found'): ProblemError {
    return new ProblemError(404, { type: PROBLEM_TYPES.notFound, detail });
  }
  static conflict(detail: string): ProblemError {
    return new ProblemError(409, { type: PROBLEM_TYPES.conflict, detail });
  }
}
