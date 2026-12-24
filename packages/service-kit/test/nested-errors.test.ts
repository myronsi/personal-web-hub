import { Writable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { fromPglite, PgBoss } from 'pg-boss';
import { describe, expect, it } from 'vitest';
import { createLogger, OutboxRelay, PgBossBus, type OutboxStore } from '../src/index.js';

const HOST = 'db.invented.test';
const ADDRESS = '192.0.2.10';

function capture() {
  const lines: { err: Record<string, unknown>; msg: string }[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString()) as (typeof lines)[number]);
      callback();
    },
  });
  const logger = createLogger({ service: 'records', destination: stream });
  return { lines, logger, output: () => JSON.stringify(lines) };
}

const databaseError = (marker: string) =>
  Object.assign(new Error(`invalid input syntax for type uuid: "${marker}"`), {
    code: '22P02',
    severity: 'ERROR',
    routine: 'string_to_uuid',
    detail: `Value ${marker} is wrong`,
  });

const refused = () =>
  Object.assign(new Error(`connect ECONNREFUSED ${ADDRESS}:5432 ${HOST}`), {
    code: 'ECONNREFUSED',
    address: ADDRESS,
    hostname: HOST,
  });

const redacted = {
  code: '22P02',
  severity: 'ERROR',
  routine: 'string_to_uuid',
  message: 'invalid input syntax for type uuid: "[redacted]"',
};

const unreachable = { code: 'ECONNREFUSED', message: 'connection failed' };

async function relayFailure(logger: ReturnType<typeof capture>['logger'], failure: unknown) {
  const stored: string[] = [];
  const store = {
    purgeSent: () => Promise.resolve(0),
    withPendingBatch: (_limit: number, work: (batch: object) => Promise<unknown>) =>
      work({
        rows: [{ id: 'event-1', type: 'records.record.updated', attempts: 0 }],
        markSent: () => Promise.resolve(),
        markFailed: (_id: string, message: string) => {
          stored.push(message);
          return Promise.resolve();
        },
      }),
  } as unknown as OutboxStore;
  const publisher = {
    publish: () => Promise.reject(failure as Error),
  };
  await new OutboxRelay(store, publisher, logger).relayOnce();
  return stored[0];
}

describe('nested errors', () => {
  it('redacts the values pg-boss copies into its AggregateError', async () => {
    const { lines, logger, output } = capture();
    const boss = new PgBoss({
      db: fromPglite(new PGlite()),
      schema: 'pgboss',
      supervise: false,
      schedule: false,
      useListenNotify: false,
    });
    const bus = new PgBossBus({ service: 'records', logger, boss });
    await bus.start();

    const failure = await bus
      .publish({ id: 'INVENTED-MARKER-29', type: 'records.record.created' } as never)
      .catch((error: unknown) => error);
    const stored = await relayFailure(logger, failure);
    await bus.stop();

    expect(output()).not.toContain('INVENTED-MARKER-29');
    expect(stored).not.toContain('INVENTED-MARKER-29');
    expect(stored).toContain('invalid input syntax for type uuid: "[redacted]"');
    const line = lines.find((entry) => entry.msg === 'outbox publish failed')!;
    expect(line.err['aggregateErrors']).toContainEqual({
      message:
        'notifications/records.record.created: invalid input syntax for type uuid: "[redacted]"',
    });
  }, 60_000);

  it('applies the database rules to every entry of an AggregateError', async () => {
    const { lines, logger, output } = capture();
    const failure = new AggregateError(
      [databaseError('invented-marker-a'), databaseError('invented-marker-b')],
      'two writes failed',
    );
    logger.warn({ err: failure }, 'write failed');

    expect(output()).not.toContain('invented-marker');
    expect(lines[0]!.err).toMatchObject({ type: 'AggregateError', message: 'two writes failed' });
    expect(lines[0]!.err['aggregateErrors']).toEqual([redacted, redacted]);
    expect(await relayFailure(logger, failure)).toBe(
      `two writes failed; ${redacted.message}; ${redacted.message}`,
    );
  });

  it('keeps only the code of a network error anywhere in a cause chain', async () => {
    const { lines, logger, output } = capture();
    const failure = new TypeError('fetch failed', { cause: refused() });
    logger.error({ err: failure }, 'call failed');
    logger.error({ err: new AggregateError([`ai/q: ${refused().message}`], 'publish failed') });
    logger.error(
      {
        err: new Error('fetch failed', {
          cause: Object.assign(new Error(`Connect Timeout Error (${ADDRESS}:443)`), {
            code: 'UND_ERR_CONNECT_TIMEOUT',
          }),
        }),
      },
      'call failed',
    );
    const stored = await relayFailure(logger, failure);

    for (const secret of [HOST, ADDRESS]) {
      expect(output()).not.toContain(secret);
      expect(stored).not.toContain(secret);
    }
    expect(lines[0]!.err['cause']).toEqual(unreachable);
    expect(lines[0]!.err['stack']).not.toContain('caused by');
    expect(lines[1]!.err['aggregateErrors']).toEqual([unreachable]);
    expect(lines[2]!.err['cause']).toEqual({
      code: 'UND_ERR_CONNECT_TIMEOUT',
      message: 'connection failed',
    });
    expect(stored).toBe('fetch failed; connection failed (ECONNREFUSED)');
  });

  it('stops at a cycle and at the depth limit', async () => {
    const { lines, logger } = capture();
    const first = new Error('first');
    first.cause = new Error('second', { cause: first });
    logger.error({ err: first }, 'cyclic');
    let chain = new Error('level 9');
    for (let level = 8; level >= 0; level -= 1) {
      chain = new Error(`level ${level}`, { cause: chain });
    }
    logger.error({ err: chain }, 'deep');

    expect(lines[0]!.err['cause']).toEqual({ type: 'Error', message: 'second' });
    expect(JSON.stringify(lines[1]!.err['cause'])).toContain('level 4');
    expect(JSON.stringify(lines[1]!.err['cause'])).not.toContain('level 5');
    expect(await relayFailure(logger, first)).toBe('first; second');
  });

  it('keeps scalar properties and drops objects attached to an error', () => {
    const { lines, logger, output } = capture();
    const failure = Object.assign(new Error('request failed'), {
      status: 502,
      token: 'invented-marker-token',
      response: { body: 'invented-marker-body' },
      original: refused(),
    });
    logger.error({ err: failure }, 'call failed');

    expect(lines[0]!.err).toMatchObject({ status: 502, token: '[redacted]' });
    for (const secret of ['invented-marker', HOST, ADDRESS]) {
      expect(output()).not.toContain(secret);
    }
  });
});
