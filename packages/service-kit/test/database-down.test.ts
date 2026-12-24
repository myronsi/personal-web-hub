import { EventEmitter } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { Writable } from 'node:stream';
import { Test } from '@nestjs/testing';
import type { PgBoss } from 'pg-boss';
import request from 'supertest';
import { describe, expect, it, onTestFinished } from 'vitest';
import { AppModule } from '../example/src/app.module.js';
import {
  configureApp,
  createLogger,
  DatabaseUnavailableError,
  EVENT_BUS,
  LOGGER,
  OutboxRelay,
  PgBossBus,
  PgDatabase,
  runHealthChecks,
  type OutboxStore,
} from '../src/index.js';
import { createTestConfig, forwardAuthHeaders, InMemoryBus } from '../src/testing/index.js';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      callback();
    },
  });
  return { lines, logger: createLogger({ service: 'records', destination }) };
}

async function silentDatabase(): Promise<string> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return `postgres://svc:test-only@127.0.0.1:${port}/hub`;
}

const networkError = () =>
  Object.assign(new Error('getaddrinfo ENOTFOUND db.invalid'), {
    code: 'ENOTFOUND',
    hostname: 'db.invalid',
  });

describe('while the database is down', () => {
  it('answers 503 within the connection timeout and logs one health line', async () => {
    const { config, pairs } = await createTestConfig('records');
    config.database = { ...config.database, url: await silentDatabase(), connectTimeoutMs: 300 };
    const { lines, logger } = capture();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register({ config, background: false })],
    })
      .overrideProvider(EVENT_BUS)
      .useValue(new InMemoryBus())
      .overrideProvider(LOGGER)
      .useValue(logger)
      .compile();
    const app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    onTestFinished(() => app.close());
    const user = await forwardAuthHeaders(pairs.auth!, { userId: 'user-1' });

    await app.listen(0, '127.0.0.1');
    const send = () =>
      request(app.getHttpServer())
        .post('/v1/records')
        .set({ ...user, 'x-request-id': 'req-down' })
        .send({ type: 'note', title: 'x' })
        .expect(503);
    const moreThanThePoolHolds = 12;
    const started = Date.now();
    const responses = await Promise.all(Array.from({ length: moreThanThePoolHolds }, send));
    expect(Date.now() - started).toBeLessThan(3000);
    for (const response of responses) {
      expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(response.body).toMatchObject({
        type: 'urn:hub:problem:unavailable',
        requestId: 'req-down',
      });
    }

    await request(app.getHttpServer()).get('/healthz').expect(503);
    await request(app.getHttpServer()).get('/healthz').expect(503);

    expect(lines.map((line) => line['msg'])).toEqual([
      ...Array<string>(moreThanThePoolHolds).fill('request completed'),
      'health check failed',
    ]);
    const log = JSON.stringify(lines);
    expect(log).not.toContain('127.0.0.1');
    expect(log).not.toContain('stack');
  });

  it('turns connection failures of a query into one error type', async () => {
    const { logger } = capture();
    const db = new PgDatabase({
      connectionString: await silentDatabase(),
      schema: 'records',
      logger,
      connectTimeoutMs: 200,
    });
    onTestFinished(() => db.close());
    await expect(db.query('SELECT 1')).rejects.toBeInstanceOf(DatabaseUnavailableError);
    await expect(db.transaction((tx) => tx.query('SELECT 1'))).rejects.toBeInstanceOf(
      DatabaseUnavailableError,
    );
  });

  it('logs a network error as code and fixed message, without host or stack', () => {
    const { lines, logger } = capture();
    const timedOut = new Error('Connection terminated due to connection timeout');
    logger.error({ err: networkError() }, 'pg-boss error');
    logger.error(networkError());
    logger.error({ err: timedOut });

    expect(lines.map((line) => line['err'])).toEqual([
      { code: 'ENOTFOUND', message: 'connection failed' },
      { code: 'ENOTFOUND', message: 'connection failed' },
      { code: 'ETIMEDOUT', message: 'connection failed' },
    ]);
    expect(JSON.stringify(lines)).not.toContain('db.invalid');
  });

  it('logs one line when health turns bad and one when it recovers', async () => {
    const { lines, logger } = capture();
    const state = { failing: false };
    let down = true;
    const checks = [
      {
        name: 'database',
        check: () => (down ? Promise.reject(networkError()) : Promise.resolve(undefined)),
      },
    ];
    const run = () =>
      runHealthChecks(checks, { service: 'records', version: 'test', logger, state });
    await run();
    await run();
    down = false;
    await run();
    await run();

    expect(lines.map((line) => [line['level'], line['msg']])).toEqual([
      ['warn', 'health check failed'],
      ['info', 'health checks recovered'],
    ]);
  });

  it('logs a lost pg-boss connection as one warn line and keeps unavailability quiet', () => {
    const { lines, logger } = capture();
    const boss = new EventEmitter();
    new PgBossBus({ service: 'records', logger, boss: boss as unknown as PgBoss });
    boss.emit('error', Object.assign(new Error('terminating'), { code: '57P01', client: {} }));
    boss.emit('error', networkError());

    expect(lines).toHaveLength(1);
    expect(Object.keys(lines[0]!).sort()).toEqual(['code', 'level', 'msg', 'service', 'time']);
    expect(lines[0]).toMatchObject({
      level: 'warn',
      code: '57P01',
      msg: 'database connection lost',
    });
  });

  it('logs a failing outbox once and stores the redacted message', async () => {
    const stored: string[] = [];
    const rejected = Object.assign(new Error('invalid input syntax for type uuid: "secret"'), {
      code: '22P02',
      severity: 'ERROR',
    });
    const store = (load: () => unknown) =>
      ({
        purgeSent: () => Promise.resolve(0),
        withPendingBatch: async (_limit: number, work: (batch: object) => Promise<unknown>) => {
          load();
          return work({
            rows: [{ id: 'event-1', type: 'records.record.updated', attempts: 0 }],
            markSent: () => undefined,
            markFailed: (_id: string, message: string) => stored.push(message),
          });
        },
      }) as unknown as OutboxStore;
    const poll = async (load: () => unknown, publish: () => Promise<void>) => {
      const { lines, logger } = capture();
      const relay = new OutboxRelay(store(load), { publish }, logger, { pollIntervalMs: 5 });
      relay.start();
      await new Promise((resolve) => setTimeout(resolve, 80));
      await relay.stop();
      return lines.map((line) => line['msg']);
    };
    const published = () => Promise.resolve();

    expect(
      await poll(
        () => undefined,
        () => Promise.reject(rejected),
      ),
    ).toEqual(['outbox publish failed']);
    expect(stored[0]).toBe('invalid input syntax for type uuid: "[redacted]"');
    expect(
      await poll(
        () => undefined,
        () => Promise.reject(networkError()),
      ),
    ).toEqual([]);
    const down = () => {
      throw new DatabaseUnavailableError('ECONNREFUSED');
    };
    expect(await poll(down, published)).toEqual([]);
    const broken = () => {
      throw new Error('broken');
    };
    expect(await poll(broken, published)).toEqual(['outbox relay iteration failed']);
  });
});
