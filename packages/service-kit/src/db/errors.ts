const NETWORK_CODES: ReadonlySet<string> = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const SERVER_UNAVAILABLE_CODE = /^(08|57P0[123]|53300)/;
const DRIVER_FAILURE =
  /^(Connection terminated|Query read timeout|timeout exceeded when trying to connect|Client has encountered a connection error)/;

export const CONNECTION_FAILED = 'connection failed';

export class DatabaseUnavailableError extends Error {
  constructor(
    readonly code: string,
    readonly writeMayApply = false,
  ) {
    super('database unavailable');
    this.name = 'DatabaseUnavailableError';
  }
}

export interface ServerError {
  severity: string;
  code?: string;
  message?: string;
  routine?: string;
}

export function isServerError(value: unknown): value is ServerError {
  return typeof value === 'object' && value !== null && 'severity' in value;
}

export function redactQuoted(text: string): string {
  return text.replace(/"[\s\S]*"/, '"[redacted]"').replace(/\b0x[0-9a-f]{2}\b/gi, '[redacted]');
}

export function networkCodeIn(text: string): string | undefined {
  return text.split(/\W+/).find((word) => NETWORK_CODES.has(word));
}

export function redactedMessage({ code, message }: ServerError): string | undefined {
  return code?.startsWith('22') && message !== undefined ? redactQuoted(message) : message;
}

export function connectionFailureCode(error: unknown): string | undefined {
  if (error instanceof DatabaseUnavailableError) {
    return error.code;
  }
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code === 'string') {
    const refused = isServerError(error) && SERVER_UNAVAILABLE_CODE.test(code);
    return refused || NETWORK_CODES.has(code) ? code : undefined;
  }
  if (typeof message !== 'string' || !DRIVER_FAILURE.test(message)) {
    return undefined;
  }
  return message.includes('timeout') ? 'ETIMEDOUT' : 'ECONNRESET';
}

export async function reachDatabase<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    const code = connectionFailureCode(error);
    throw code ? new DatabaseUnavailableError(code) : error;
  }
}
