import { problem, ProblemDetailsSchema, type ApiRoute } from '@hub/contracts';
import type { z } from 'zod';
import { ApiError } from './clients.js';

export const DEFAULT_HUB_ORIGIN = 'http://127.0.0.1:8080';

export const hubOrigin = (configured: unknown): string =>
  new URL(typeof configured === 'string' && configured !== '' ? configured : DEFAULT_HUB_ORIGIN)
    .origin;

export interface HubCall<T> {
  route: ApiRoute;
  schema: z.ZodType<T>;
  body?: unknown;
  query?: Record<string, string>;
  accessToken?: string;
}

export async function callHub<T>(origin: string, call: HubCall<T>): Promise<T> {
  const url = new URL(call.route.path, origin);
  url.search = new URLSearchParams(call.query).toString();
  const headers = new Headers();
  if (call.body !== undefined) headers.set('content-type', 'application/json');
  if (call.accessToken !== undefined) headers.set('authorization', `Bearer ${call.accessToken}`);
  const response = await fetch(url, {
    method: call.route.method.toUpperCase(),
    headers,
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
    credentials: 'omit',
  });
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ProblemDetailsSchema.safeParse(answer);
    throw new ApiError(parsed.success ? parsed.data : problem(response.status));
  }
  const parsed = call.schema.safeParse(answer);
  if (!parsed.success) {
    throw new ApiError(problem(502, { detail: 'The Hub sent an answer the app cannot read' }));
  }
  return parsed.data;
}
