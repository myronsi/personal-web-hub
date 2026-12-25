import { Writable } from 'node:stream';
import { isTraceparent, isUuidV7 } from '@hub/contracts';
import { describe, expect, it } from 'vitest';
import {
  createLogger,
  getRequestContext,
  OutboxRelay,
  PinoNestLogger,
  propagationHeaders,
  resolveRequestId,
  resolveTraceparent,
  runHealthChecks,
  runWithRequestContext,
  type OutboxStore,
} from '../src/index.js';
import { PgliteDatabase } from '../src/testing/pglite.js';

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
  it('redacts the device token, the otpauth URI and the refresh cookie', () => {
    const { lines, stream } = capture();
    const logger = createLogger({ service: 'auth', destination: stream });
    const marker = 'invented-secret-9c1d';
    logger.info({
      deviceToken: marker,
      body: { otpauthUri: `otpauth://totp/hub?secret=${marker}` },
      cookies: { hub_refresh: marker, HUB_REFRESH: marker },
    });
    expect(JSON.stringify(lines)).not.toContain(marker);
    expect(lines[0]).toMatchObject({
      deviceToken: '[redacted]',
      body: { otpauthUri: '[redacted]' },
      cookies: { hub_refresh: '[redacted]', HUB_REFRESH: '[redacted]' },
    });
  });

  it('keeps the row data of a database error out of the log', async () => {
    const marker = 'invented-marker-7f3a';
    const db = await PgliteDatabase.create('records');
    await db.query('CREATE TABLE titles (title text PRIMARY KEY)');
    await db.query('INSERT INTO titles VALUES ($1)', [marker]);
    const fail = (text: string, value: string) =>
      db.query(text, [value]).then(
        () => expect.fail('the query had to fail'),
        (error: unknown) => error as Error & { detail?: string; where?: string },
      );
    const duplicate = await fail('INSERT INTO titles VALUES ($1)', marker);
    const badJson = await fail('SELECT $1::text::json', `{"note": "${marker}"`);
    const badUuid = await fail('SELECT $1::uuid', `${marker} "${marker}`);
    const missingTable = await db
      .query('SELECT * FROM missing_table')
      .catch((error: unknown) => error);
    const badBytes = await fail(`SELECT convert_from($1::text::bytea, 'UTF8')`, '\\xff');
    await db.close();
    expect(badBytes.message).toContain('0xff');
    expect(duplicate.detail).toContain(marker);
    expect(badJson.where).toContain(marker);

    const { lines, stream } = capture();
    const logger = createLogger({ service: 'records', destination: stream });
    for (const error of [duplicate, badJson]) {
      logger.error({ err: error }, 'unhandled error');
      logger.error(error);
      const copied = Object.assign({}, error, { message: error.message, queue: 'jobs' });
      logger.error({ err: copied }, 'pg-boss error');
    }
    logger.error({ err: new Error('plain') }, 'unhandled error');

    expect(JSON.stringify(lines)).not.toContain(marker);
    expect(Object.keys(lines[0]?.['err'] as object).sort()).toEqual([
      'code',
      'message',
      'routine',
      'severity',
    ]);
    expect(lines[0]).toMatchObject({ err: { code: '23505', severity: 'ERROR' } });
    expect(lines.at(-1)).toHaveProperty('err.stack');

    const quoted = capture();
    const quoting = createLogger({ service: 'records', destination: quoted.stream });
    quoting.error({ err: badUuid }, 'unhandled error');
    quoting.error(badUuid);
    quoting.error({ err: badUuid });
    new PinoNestLogger(quoting).error(badUuid);
    await runHealthChecks([{ name: 'typed', check: () => Promise.reject(badUuid) }], {
      service: 'records',
      version: 'test',
      logger: quoting,
    });
    const row = { id: 'event-1', type: 'records.record.updated', attempts: 0 };
    const store = {
      withPendingBatch: (_limit: number, work: (batch: object) => Promise<unknown>) =>
        work({ rows: [row], markSent: () => undefined, markFailed: () => undefined }),
    } as unknown as OutboxStore;
    await new OutboxRelay(store, { publish: () => Promise.reject(badUuid) }, quoting).relayOnce();

    const redacted = 'invalid input syntax for type uuid: "[redacted]"';
    expect(JSON.stringify(quoted.lines)).not.toContain(marker);
    expect(quoted.lines).toHaveLength(6);
    for (const line of quoted.lines) {
      expect(line).toMatchObject({ err: { code: '22P02', message: redacted } });
    }
    expect(quoted.lines.slice(1, 4).map((line) => line['msg'])).toEqual([
      redacted,
      redacted,
      redacted,
    ]);

    const bytes = capture();
    createLogger({ service: 'records', destination: bytes.stream }).error(badBytes);
    expect(JSON.stringify(bytes.lines)).not.toContain('0xff');
    expect(bytes.lines[0]).toMatchObject({ err: { code: '22021' } });

    quoting.error(missingTable as Error);
    const missing = 'relation "missing_table" does not exist';
    expect(quoted.lines.at(-1)).toMatchObject({
      msg: missing,
      err: { code: '42P01', message: missing },
    });
  });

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
