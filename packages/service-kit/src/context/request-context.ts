import { AsyncLocalStorage } from 'node:async_hooks';
import {
  childTraceparent,
  isTraceparent,
  newTraceparent,
  newUuidV7,
  REQUEST_ID_PATTERN,
} from '@hub/contracts';
import type { Principal } from '../auth/principal.js';

/** Per-request (or per-event) context, carried through async calls. */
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

/** Accepts a well-formed incoming request id, otherwise makes a new one (UUID v7). */
export function resolveRequestId(incoming: string | string[] | undefined): string {
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value !== undefined && REQUEST_ID_PATTERN.test(value) ? value : newUuidV7();
}

/** Continues an incoming W3C trace or starts a new one. */
export function resolveTraceparent(incoming: string | string[] | undefined): string {
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value !== undefined && isTraceparent(value) ? childTraceparent(value) : newTraceparent();
}

/** Headers to send on an outgoing call so the request can be followed across services. */
export function propagationHeaders(): Record<string, string> {
  const context = getRequestContext();
  if (!context) {
    return { 'x-request-id': newUuidV7(), traceparent: newTraceparent() };
  }
  return { 'x-request-id': context.requestId, traceparent: childTraceparent(context.traceparent) };
}
