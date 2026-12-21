import {
  HEADERS,
  PROBLEM_CONTENT_TYPE,
  ProblemDetailsSchema,
  type ProblemDetails,
} from '@hub/contracts';
import { propagationHeaders } from '../context/request-context.js';
import type { TokenIssuer } from '../auth/token-issuer.js';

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
  /** Target service name; also the token audience. */
  target: string;
  /** Internal base URL, e.g. `http://records:3000`. */
  baseUrl: string;
  issuer: TokenIssuer;
  /** Defaults to global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface ServiceRequestOptions {
  body?: unknown;
  scopes?: readonly string[];
  actingUserId?: string;
  signal?: AbortSignal;
}

/**
 * HTTP client for internal calls over the Docker network: adds a fresh service token,
 * `x-request-id` and `traceparent`, sends and parses JSON, and turns problem responses
 * into `ServiceCallError`.
 */
export class ServiceClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ServiceClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async request<T = unknown>(
    method: string,
    path: `/${string}`,
    options: ServiceRequestOptions = {},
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
    const signal = options.signal ?? AbortSignal.timeout(this.options.timeoutMs ?? 10_000);
    const response = await this.fetchImpl(new URL(path, this.options.baseUrl), {
      method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal,
    });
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
}
