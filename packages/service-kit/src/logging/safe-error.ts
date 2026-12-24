import {
  CONNECTION_FAILED,
  connectionFailureCode,
  isServerError,
  networkCodeIn,
  redactedMessage,
  redactQuoted,
} from '../db/errors.js';

const MAX_DEPTH = 4;

interface SafeError {
  type?: string | undefined;
  code?: string | number | undefined;
  message?: string | undefined;
  routine?: string | undefined;
  severity?: string | undefined;
  cause?: SafeError;
  aggregateErrors?: SafeError[];
}

function describeObject(error: object): SafeError {
  if (isServerError(error)) {
    const { code, routine, severity } = error;
    return { code, message: redactedMessage(error), routine, severity };
  }
  const networkCode = connectionFailureCode(error);
  if (networkCode) {
    return { code: networkCode, message: CONNECTION_FAILED };
  }
  const { code, message } = error as { code?: unknown; message?: unknown };
  return {
    type: (error.constructor as { name: string } | undefined)?.name,
    code: typeof code === 'string' || typeof code === 'number' ? code : undefined,
    message: typeof message === 'string' ? message : undefined,
  };
}

function describeText(text: string): SafeError {
  const code = networkCodeIn(text);
  return code ? { code, message: CONNECTION_FAILED } : { message: redactQuoted(text) };
}

function safeTree(value: unknown, depth = 0, path = new Set<unknown>()): SafeError | undefined {
  if (typeof value === 'string') {
    return describeText(value);
  }
  if (typeof value !== 'object' || value === null || path.has(value)) {
    return undefined;
  }
  const node = describeObject(value);
  if (depth === MAX_DEPTH) {
    return node;
  }
  path.add(value);
  const { cause, errors } = value as { cause?: unknown; errors?: unknown };
  const inner = safeTree(cause, depth + 1, path);
  if (inner) {
    node.cause = inner;
  }
  if (Array.isArray(errors)) {
    node.aggregateErrors = errors.flatMap((item) => safeTree(item, depth + 1, path) ?? []);
  }
  path.delete(value);
  return node;
}

export function serializeError(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) {
    return error;
  }
  const node = safeTree(error);
  if (isServerError(error) || connectionFailureCode(error)) {
    return node;
  }
  const { message, stack } = error as { message?: unknown; stack?: unknown };
  if (typeof message !== 'string') {
    return error;
  }
  const scalars = Object.entries(error).filter(
    ([, value]) => typeof value !== 'object' && typeof value !== 'function',
  );
  return { ...Object.fromEntries(scalars), ...node, stack };
}

function texts({ code, message, cause, aggregateErrors = [] }: SafeError): string[] {
  const own = message === CONNECTION_FAILED ? `${message} (${code})` : message;
  const inner = cause ? [cause, ...aggregateErrors] : aggregateErrors;
  return [...(own ? [own] : []), ...inner.flatMap(texts)];
}

export function errorText(error: unknown): string {
  const node = safeTree(error);
  return node ? texts(node).join('; ') : String(error);
}
