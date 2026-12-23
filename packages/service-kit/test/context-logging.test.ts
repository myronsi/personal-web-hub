import { Writable } from 'node:stream';
import { isTraceparent, isUuidV7 } from '@hub/contracts';
import { describe, expect, it } from 'vitest';
import {
  createLogger,
  getRequestContext,
  propagationHeaders,
  resolveRequestId,
  resolveTraceparent,
  runWithRequestContext,
} from '../src/index.js';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      callback();
    },
  });
  return { lines, stream };
}

describe('request context', () => {
  it('accepts a valid incoming request id and replaces an invalid one', () => {
    expect(resolveRequestId('abc-123')).toBe('abc-123');
    expect(isUuidV7(resolveRequestId('bad id with spaces'))).toBe(true);
    expect(isUuidV7(resolveRequestId(undefined))).toBe(true);
    expect(resolveRequestId(['first', 'second'])).toBe('first');
  });

  it('continues an incoming trace with a new span', () => {
    const incoming = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const next = resolveTraceparent(incoming);
    expect(next.slice(0, 35)).toBe(incoming.slice(0, 35));
    expect(next).not.toBe(incoming);
    expect(isTraceparent(resolveTraceparent('junk'))).toBe(true);
  });

  it('propagates the request id to outgoing calls', async () => {
    const context = {
      requestId: 'req-42',
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    };
    await runWithRequestContext(context, async () => {
      await Promise.resolve();
      expect(getRequestContext()?.requestId).toBe('req-42');
      const headers = propagationHeaders();
      expect(headers['x-request-id']).toBe('req-42');
      expect(headers.traceparent?.slice(0, 35)).toBe(context.traceparent.slice(0, 35));
    });
    expect(getRequestContext()).toBeUndefined();
  });
});

describe('logger', () => {
  it('writes JSON lines with service, level and the request id', () => {
    const { lines, stream } = capture();
    const logger = createLogger({ service: 'records', destination: stream });
    runWithRequestContext(
      {
        requestId: 'req-1',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      },
      () => {
        logger.info({ recordId: 'records:note:1' }, 'saved');
      },
    );
    logger.warn('outside');
    expect(lines[0]).toMatchObject({
      service: 'records',
      level: 'info',
      msg: 'saved',
      requestId: 'req-1',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    });
    expect(typeof lines[0]?.time).toBe('string');
    expect(lines[1]).not.toHaveProperty('requestId');
  });

  it('redacts credentials', () => {
    const { lines, stream } = capture();
    const logger = createLogger({ service: 'auth', destination: stream });
    logger.info(
      {
        req: { headers: { authorization: 'Bearer synthetic', cookie: 'x=y' } },
        user: { password: 'synthetic' },
      },
      'request',
    );
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain('Bearer synthetic');
    expect(text).not.toContain('x=y');
    expect(text).not.toContain('"synthetic"');
    expect(text).toContain('[redacted]');
  });

  it('redacts sensitive keys at any depth and keeps errors intact', () => {
    const { lines, stream } = capture();
    const logger = createLogger({ service: 'auth', destination: stream });
    logger.warn(
      {
        call: { request: { body: { user: { passphrase: 'synthetic-deep' } }, apiKey: 'k-1' } },
        items: [{ refreshToken: 'synthetic-refresh' }],
        err: new Error('boom'),
      },
      'nested',
    );
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain('synthetic-deep');
    expect(text).not.toContain('k-1');
    expect(text).not.toContain('synthetic-refresh');
    expect(lines[0]).toMatchObject({ err: { message: 'boom' } });
  });
});
