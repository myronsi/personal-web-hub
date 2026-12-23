import {
  HEADERS,
  IDEMPOTENCY_KEY_PATTERN,
  PROBLEM_CONTENT_TYPE,
  ProblemDetailsSchema,
  type ProblemDetails,
} from '@hub/contracts';
import { propagationHeaders } from '../context/request-context.js';
import type { TokenIssuer } from '../auth/token-issuer.js';

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError;
}

export class ServiceCallError extends Error {
  constructor(
    readonly status: number,
    readonly problem: ProblemDetails | undefined,
    target: string,
  ) {
    super(`Call to ${target} failed with ${status}${problem?.title ? `: ${problem.title}` : ''}`);
    this.name = 'ServiceCallError';
  }
}

export interface ServiceClientOptions {
  target: string;
  baseUrl: string;
  issuer: TokenIssuer;
  fetch?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  retryBaseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface ServiceRequestOptions {
  body?: unknown;
  scopes?: readonly string[];
  actingUserId?: string;
  signal?: AbortSignal;
  idempotencyKey?: string;
}

export const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'OPTIONS',
  'PUT',
  'DELETE',
]);
export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);
export const DEFAULT_SERVICE_RETRIES = 2;

class RetryableResponse extends Error {
  constructor(readonly status: number) {
    super(`Retryable status ${status}`);
  }
}

export class ServiceClient {
  private readonly fetchImpl: typeof fetch;
  private readonly origin: string;

  constructor(private readonly options: ServiceClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.origin = new URL(options.baseUrl).origin;
  }

  resolve(path: string): URL {
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
      throw new Error(`Service path must be a path on ${this.options.target}`);
    }
    const url = new URL(path, this.options.baseUrl);
    if (url.origin !== this.origin) {
      throw new Error(`Service path must be a path on ${this.options.target}`);
    }
    return url;
  }

  async request<T = unknown>(
    method: string,
    path: `/${string}`,
    options: ServiceRequestOptions = {},
  ): Promise<T> {
    const url = this.resolve(path);
    const verb = method.toUpperCase();
    if (
      options.idempotencyKey !== undefined &&
      !IDEMPOTENCY_KEY_PATTERN.test(options.idempotencyKey)
    ) {
      throw new Error('Invalid idempotency key');
    }
    const retryable = IDEMPOTENT_METHODS.has(verb) || options.idempotencyKey !== undefined;
    const attempts = 1 + (retryable ? (this.options.retries ?? DEFAULT_SERVICE_RETRIES) : 0);
    const signal = options.signal ?? AbortSignal.timeout(this.options.timeoutMs ?? 10_000);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.attempt<T>(verb, url, options, signal, attempt < attempts);
      } catch (error) {
        const transient = error instanceof RetryableResponse || isNetworkError(error);
        if (!transient || attempt >= attempts || signal.aborted) {
          if (error instanceof RetryableResponse) {
            throw new ServiceCallError(error.status, undefined, this.options.target);
          }
          throw error;
        }
        await (this.options.sleep ?? defaultSleep)(this.backoff(attempt));
      }
    }
  }

  private backoff(attempt: number): number {
    const base = (this.options.retryBaseMs ?? 100) * 2 ** (attempt - 1);
    return Math.round(base * (0.5 + (this.options.random ?? Math.random)()));
  }

  private async attempt<T>(
    method: string,
    url: URL,
    options: ServiceRequestOptions,
    signal: AbortSignal,
    mayRetry: boolean,
  ): Promise<T> {
    const token = await this.options.issuer.issueServiceToken({
      audience: this.options.target,
      ...(options.scopes ? { scopes: options.scopes } : {}),
      ...(options.actingUserId ? { actingUserId: options.actingUserId } : {}),
    });
    const headers: Record<string, string> = {
      ...propagationHeaders(),
      [HEADERS.authorization]: `Bearer ${token}`,
      accept: `application/json, ${PROBLEM_CONTENT_TYPE}`,
    };
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    if (options.idempotencyKey !== undefined) {
      headers[HEADERS.idempotencyKey] = options.idempotencyKey;
    }
    const response = await this.fetchImpl(url, {
      method,
      headers,
      redirect: 'error',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal,
    });
    if (mayRetry && RETRYABLE_STATUSES.has(response.status)) {
      await response.body?.cancel();
      throw new RetryableResponse(response.status);
    }
    const text = await response.text();
    if (!response.ok) {
      let problemBody: ProblemDetails | undefined;
      try {
        problemBody = ProblemDetailsSchema.parse(JSON.parse(text));
      } catch {
        problemBody = undefined;
      }
      throw new ServiceCallError(response.status, problemBody, this.options.target);
    }
    return (text.length > 0 ? JSON.parse(text) : undefined) as T;
  }

  get<T = unknown>(path: `/${string}`, options?: ServiceRequestOptions): Promise<T> {
    return this.request<T>('GET', path, options);
  }
  post<T = unknown>(
    path: `/${string}`,
    body: unknown,
    options?: ServiceRequestOptions,
  ): Promise<T> {
    return this.request<T>('POST', path, { ...options, body });
  }
  put<T = unknown>(path: `/${string}`, body: unknown, options?: ServiceRequestOptions): Promise<T> {
    return this.request<T>('PUT', path, { ...options, body });
  }
  delete<T = unknown>(path: `/${string}`, options?: ServiceRequestOptions): Promise<T> {
    return this.request<T>('DELETE', path, options);
  }
}
