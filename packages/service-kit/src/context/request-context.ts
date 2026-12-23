import { AsyncLocalStorage } from 'node:async_hooks';
import {
  childTraceparent,
  isTraceparent,
  newTraceparent,
  newUuidV7,
  REQUEST_ID_PATTERN,
} from '@hub/contracts';
import type { Principal } from '../auth/principal.js';

export interface RequestContext {
  requestId: string;
  traceparent: string;
  principal?: Principal;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

export function resolveRequestId(incoming: string | string[] | undefined): string {
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value !== undefined && REQUEST_ID_PATTERN.test(value) ? value : newUuidV7();
}

export function resolveTraceparent(incoming: string | string[] | undefined): string {
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value !== undefined && isTraceparent(value) ? childTraceparent(value) : newTraceparent();
}

export function propagationHeaders(): Record<string, string> {
  const context = getRequestContext();
  if (!context) {
    return { 'x-request-id': newUuidV7(), traceparent: newTraceparent() };
  }
  return { 'x-request-id': context.requestId, traceparent: childTraceparent(context.traceparent) };
}
