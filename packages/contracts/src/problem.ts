import { z } from 'zod';

/** RFC 9457 media type. */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** Problem types used across Hub services. Generic HTTP errors use `about:blank`. */
export const PROBLEM_TYPES = {
  blank: 'about:blank',
  validation: 'urn:hub:problem:validation-error',
  unauthenticated: 'urn:hub:problem:unauthenticated',
  forbidden: 'urn:hub:problem:forbidden',
  notFound: 'urn:hub:problem:not-found',
  conflict: 'urn:hub:problem:conflict',
  rateLimited: 'urn:hub:problem:rate-limited',
  internal: 'urn:hub:problem:internal',
  unavailable: 'urn:hub:problem:unavailable',
} as const;

export const HTTP_STATUS_TITLES: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  410: 'Gone',
  412: 'Precondition Failed',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export const ProblemFieldErrorSchema = z
  .object({
    pointer: z
      .string()
      .meta({ description: 'JSON Pointer (RFC 6901) to the invalid member', example: '/title' }),
    detail: z.string(),
  })
  .meta({ id: 'ProblemFieldError' });

/** RFC 9457 problem details. Extension members are allowed. */
export const ProblemDetailsSchema = z
  .looseObject({
    type: z.string().default(PROBLEM_TYPES.blank),
    title: z.string(),
    status: z.number().int().min(400).max(599),
    detail: z.string().optional(),
    instance: z.string().optional(),
    requestId: z
      .string()
      .optional()
      .meta({ description: 'Value of x-request-id, to find the request in logs' }),
    errors: z.array(ProblemFieldErrorSchema).optional(),
  })
  .meta({ id: 'ProblemDetails' });

export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;
export type ProblemFieldError = z.infer<typeof ProblemFieldErrorSchema>;

export interface ProblemInit {
  type?: string;
  title?: string;
  detail?: string;
  instance?: string;
  requestId?: string;
  errors?: ProblemFieldError[];
  [extension: string]: unknown;
}

/** Builds a problem document; the title defaults to the HTTP status phrase. */
export function problem(status: number, init: ProblemInit = {}): ProblemDetails {
  const { type, title, ...rest } = init;
  const result: ProblemDetails = {
    type: type ?? PROBLEM_TYPES.blank,
    title: title ?? HTTP_STATUS_TITLES[status] ?? 'Error',
    status,
  };
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

/** Converts a zod error path to a JSON Pointer. */
export function toJsonPointer(path: readonly PropertyKey[]): string {
  if (path.length === 0) {
    return '';
  }
  return path
    .map((segment) => String(segment).replaceAll('~', '~0').replaceAll('/', '~1'))
    .reduce((pointer, segment) => `${pointer}/${segment}`, '');
}

/** Field errors for a 400 validation problem, from a zod error. */
export function fieldErrorsFromZod(error: z.ZodError): ProblemFieldError[] {
  return error.issues.map((issue) => ({
    pointer: toJsonPointer(issue.path),
    detail: issue.message,
  }));
}
