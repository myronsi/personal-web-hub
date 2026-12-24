import type { LoggerService } from '@nestjs/common';
import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import { getRequestContext } from '../context/request-context.js';
import {
  CONNECTION_FAILED,
  connectionFailureCode,
  isServerError,
  redactedMessage,
} from '../db/errors.js';

export type { Logger };

export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-hub-identity"]',
  'res.headers["set-cookie"]',
];

export const SENSITIVE_KEYS: ReadonlySet<string> = new Set(
  [
    'password',
    'passphrase',
    'token',
    'accessToken',
    'refreshToken',
    'secret',
    'privateJwk',
    'authorization',
    'cookie',
    'apiKey',
  ].map((key) => key.toLowerCase()),
);

const REDACTED = '[redacted]';
const MAX_CENSOR_DEPTH = 8;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function censorSensitive(value: unknown, depth = 0): unknown {
  if (depth > MAX_CENSOR_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => censorSensitive(item, depth + 1));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : censorSensitive(item, depth + 1),
    ]),
  );
}

function serializeError(error: unknown): unknown {
  if (isServerError(error)) {
    const { code, routine, severity } = error;
    return { code, message: redactedMessage(error), routine, severity };
  }
  const code = connectionFailureCode(error);
  return code ? { code, message: CONNECTION_FAILED } : pino.stdSerializers.err(error as Error);
}

function safeMessage(error: unknown): string | undefined {
  if (isServerError(error)) {
    return redactedMessage(error);
  }
  return connectionFailureCode(error) ? CONNECTION_FAILED : undefined;
}

export interface CreateLoggerOptions {
  service: string;
  level?: LoggerOptions['level'];
  destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const config: LoggerOptions = {
    level: options.level ?? 'info',
    base: { service: options.service },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
      log: (object) => censorSensitive(object) as Record<string, unknown>,
    },
    serializers: { err: serializeError },
    hooks: {
      logMethod(args, method) {
        const [first, text, ...rest] = args as unknown[];
        const error = first instanceof Error ? first : (first as { err?: unknown } | null)?.err;
        const safe = safeMessage(error);
        if (safe !== undefined && (text === undefined || text === (error as Error).message)) {
          method.apply(this, [first as object, safe, ...rest]);
          return;
        }
        method.apply(this, args);
      },
    },
    redact: { paths: REDACTED_PATHS, censor: REDACTED },
    mixin() {
      const context = getRequestContext();
      if (!context) {
        return {};
      }
      return { requestId: context.requestId, traceId: context.traceparent.slice(3, 35) };
    },
  };
  return options.destination ? pino(config, options.destination) : pino(config);
}

export class PinoNestLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(message: unknown, ...optional: unknown[]): void {
    this.write('info', message, optional);
  }
  error(message: unknown, ...optional: unknown[]): void {
    this.write('error', message, optional);
  }
  warn(message: unknown, ...optional: unknown[]): void {
    this.write('warn', message, optional);
  }
  debug(message: unknown, ...optional: unknown[]): void {
    this.write('debug', message, optional);
  }
  verbose(message: unknown, ...optional: unknown[]): void {
    this.write('trace', message, optional);
  }
  fatal(message: unknown, ...optional: unknown[]): void {
    this.write('fatal', message, optional);
  }

  private write(
    level: 'info' | 'error' | 'warn' | 'debug' | 'trace' | 'fatal',
    message: unknown,
    optional: unknown[],
  ): void {
    const context = typeof optional.at(-1) === 'string' ? (optional.at(-1) as string) : undefined;
    const fields: Record<string, unknown> = context ? { context } : {};
    if (level === 'error' && typeof optional[0] === 'string' && optional.length > 1) {
      fields['stack'] = optional[0];
    }
    if (message instanceof Error) {
      this.logger[level]({ ...fields, err: message }, message.message);
    } else if (typeof message === 'object' && message !== null) {
      this.logger[level]({ ...fields, ...(message as Record<string, unknown>) });
    } else {
      this.logger[level](fields, String(message));
    }
  }
}
