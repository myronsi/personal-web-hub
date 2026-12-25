import { createServer, type AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  GenericContainer,
  getContainerRuntimeClient,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';
import {
  configureApp,
  createLogger,
  EventConsumer,
  LOGGER,
  migrate,
  Outbox,
  OutboxRelay,
  PgBossBus,
  PgDatabase,
  PgOutboxStore,
  runMigrations,
  type PgDatabaseOptions,
  ServiceKitModule,
  serviceKitMigrations,
} from '../../src/index.js';
import { createTestConfig } from '../../src/testing/index.js';

const IMAGE = 'pgvector/pgvector:0.8.7-pg18-trixie';
const initScript = fileURLToPath(
  new URL('../../../../infrastructure/postgres/init/10-hub-schemas.sh', import.meta.url),
);
const SYNTHETIC_TEST_PASSWORDS = {
  POSTGRES_PASSWORD: 'admin-test-only',
  HUB_BUS_DB_PASSWORD: 'bus-test-only',
  AUTH_DB_PASSWORD: 'auth-test-only',
  AUTH_OWNER_DB_PASSWORD: 'auth-owner-test-only',
  AI_DB_PASSWORD: 'ai-test-only',
  RECORDS_DB_PASSWORD: 'records-test-only',
  RECORDS_OWNER_DB_PASSWORD: 'records-owner-test-only',
  NOTIFICATIONS_DB_PASSWORD: 'notifications-test-only',
};

const docker = inject('dockerAvailable');

const silent = pino({ level: 'silent' });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function recordUncaughtErrors(): unknown[] {
  const uncaught: unknown[] = [];
  const record = (error: unknown) => uncaught.push(error);
  process.on('uncaughtExceptionMonitor', record);
  onTestFinished(() => {
    process.off('uncaughtExceptionMonitor', record);
  });
  return uncaught;
}

describe.skipIf(!docker)('Postgres init script and service-kit against real Postgres', () => {
  let container: StartedTestContainer | undefined;
  let url: (user: string, password: string) => string;
  const opened: { close(): Promise<void> }[] = [];

  beforeAll(async () => {
    container = await new GenericContainer(IMAGE)
      .withEnvironment({
        ...SYNTHETIC_TEST_PASSWORDS,
        POSTGRES_USER: 'hub_admin',
        POSTGRES_DB: 'hub',
      })
      .withCopyFilesToContainer([
        {
          source: initScript,
          target: '/docker-entrypoint-initdb.d/10-hub-schemas.sh',
          mode: 0o755,
        },
      ])
      .withExposedPorts({ container: 5432, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .start();
    const started = container;
    const host = started.getHost();
    const port = started.getMappedPort(5432);
    url = (user, password) => {
      const connection = new URL(`postgres://${host}/hub`);
      connection.port = String(port);
      connection.username = user;
      connection.password = password;
      return connection.href;
    };
  });

  afterAll(async () => {
    for (const resource of opened.reverse()) {
      await resource.close().catch(() => undefined);
    }
    await container?.stop();
  });

  function serviceDb(
    service: keyof typeof SERVICES,
    options: Partial<PgDatabaseOptions> = {},
  ): PgDatabase {
    const db = new PgDatabase({
      connectionString: url(`svc_${service}`, SERVICES[service]),
      schema: service,
      logger: silent,
      max: 2,
      ...options,
    });
    opened.push(db);
    return db;
  }
  const recordsOwnerUrl = () =>
    url('own_records', SYNTHETIC_TEST_PASSWORDS.RECORDS_OWNER_DB_PASSWORD);

  function migrationDb(service: keyof typeof SERVICES): PgDatabase {
    const owner = OWNER_PASSWORDS[service];
    return owner === undefined
      ? serviceDb(service)
      : serviceDb(service, { connectionString: url(`own_${service}`, owner) });
  }

  const SERVICES = {
    auth: SYNTHETIC_TEST_PASSWORDS.AUTH_DB_PASSWORD,
    ai: SYNTHETIC_TEST_PASSWORDS.AI_DB_PASSWORD,
    records: SYNTHETIC_TEST_PASSWORDS.RECORDS_DB_PASSWORD,
    notifications: SYNTHETIC_TEST_PASSWORDS.NOTIFICATIONS_DB_PASSWORD,
  };
  const OWNER_PASSWORDS: Partial<Record<keyof typeof SERVICES, string>> = {
    auth: SYNTHETIC_TEST_PASSWORDS.AUTH_OWNER_DB_PASSWORD,
    records: SYNTHETIC_TEST_PASSWORDS.RECORDS_OWNER_DB_PASSWORD,
  };

  it('lets a split service use the sequences of the tables its owner creates', async () => {
    const owner = migrationDb('records');
    await owner.query('CREATE TABLE records.sequence_probe (id serial)');
    await owner.close();
    const inserted = await serviceDb('records').query(
      'INSERT INTO records.sequence_probe DEFAULT VALUES RETURNING id',
    );
    expect(inserted.rows).toEqual([{ id: 1 }]);
  });

  it('each service migrates only its own schema', async () => {
    for (const service of Object.keys(SERVICES) as (keyof typeof SERVICES)[]) {
      const applied = await runMigrations({
        db: migrationDb(service),
        migrations: serviceKitMigrations,
      });
      expect(applied).toEqual(['service-kit/0001_outbox', 'service-kit/0002_processed_events']);
    }
  });

  it('a service cannot read or write another schema, public or the bus schema', async () => {
    const records = serviceDb('records');
    await expect(records.query('SELECT * FROM auth.outbox')).rejects.toThrow(/permission denied/);
    await expect(records.query('CREATE TABLE public.leak (x int)')).rejects.toThrow(
      /permission denied/,
    );
    await expect(records.query('CREATE TABLE auth.leak (x int)')).rejects.toThrow(
      /permission denied/,
    );
    await expect(records.query('CREATE SCHEMA rogue')).rejects.toThrow(/permission denied/);
    await expect(records.query('SELECT * FROM pgboss.job')).rejects.toThrow(
      /permission denied|does not exist/,
    );
  });

  it('services can use the pgvector type from the extensions schema', async () => {
    const records = serviceDb('records');
    await runMigrations({
      db: migrationDb('records'),
      migrations: [
        ...serviceKitMigrations,
        { id: '0001_vectors', sql: 'CREATE TABLE embeddings (id int PRIMARY KEY, v vector(3));' },
      ],
    });
    await records.query("INSERT INTO embeddings VALUES (1, '[1,2,3]')");
    const { rows } = await records.query<{ distance: number }>(
      "SELECT v <-> '[1,2,4]' AS distance FROM embeddings",
    );
    expect(rows[0]?.distance).toBeCloseTo(1);
  });

  it('a wrong password is refused', async () => {
    const client = new pg.Client({ connectionString: url('svc_records', 'wrong') });
    await expect(client.connect()).rejects.toThrow(/password authentication failed/);
  });

  it('outbox → pg-boss (bus role) → consumer works across two services', async () => {
    const busUrl = url('hub_bus', SYNTHETIC_TEST_PASSWORDS.HUB_BUS_DB_PASSWORD);
    const recordsBus = new PgBossBus({
      service: 'records',
      logger: silent,
      connectionString: busUrl,
    });
    const notificationsBus = new PgBossBus({
      service: 'notifications',
      logger: silent,
      connectionString: busUrl,
    });
    await recordsBus.start();
    await notificationsBus.start();
    opened.push({ close: () => recordsBus.stop() }, { close: () => notificationsBus.stop() });

    const records = serviceDb('records');
    const notifications = serviceDb('notifications');
    const handled: string[] = [];
    const consumer = new EventConsumer('notifications', notifications, silent);
    consumer.on('records.record.updated', (event) => {
      handled.push(event.id);
      return Promise.resolve();
    });
    await consumer.attach(notificationsBus);

    const event = await records.transaction((tx) =>
      new Outbox('records').enqueue(tx, 'records.record.updated', {
        recordId: 'records:task:3',
        recordType: 'task',
        revision: 2,
        changedFields: ['dueAt'],
        updatedBy: 'user',
      }),
    );
    expect(
      await new OutboxRelay(new PgOutboxStore(records), recordsBus, silent).relayOnce(),
    ).toEqual({ sent: 1, failed: 0 });
    await expect.poll(() => handled, { timeout: 30_000, interval: 250 }).toEqual([event.id]);

    await recordsBus.publish(event);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(handled).toEqual([event.id]);
  });

  it('a connection lost between two queries of a transaction fails only the transaction', async () => {
    const uncaught = recordUncaughtErrors();
    const records = serviceDb('records');

    await expect(
      records.transaction(async (tx) => {
        const { rows } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await records.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid]);
        await new Promise((resolve) => setTimeout(resolve, 500));
        await tx.query('SELECT 1');
      }),
    ).rejects.toThrow();

    await expect(records.query('SELECT 1 AS ok')).resolves.toMatchObject({ rows: [{ ok: 1 }] });
    expect(uncaught).toEqual([]);
  });

  it('a query waiting for a busy pool fails within the connection timeout', async () => {
    const records = serviceDb('records', { max: 1, connectTimeoutMs: 300 });
    let release: () => void = () => undefined;
    let holder: Promise<void> | undefined;
    await new Promise<void>((entered) => {
      holder = records.transaction(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
            entered();
          }),
      );
    });

    const started = Date.now();
    await expect(records.query('SELECT 1')).rejects.toMatchObject({
      name: 'DatabaseUnavailableError',
      code: 'ETIMEDOUT',
    });
    expect(Date.now() - started).toBeLessThan(2000);
    release();
    await holder;
  });

  it('a frozen database cannot hold a query past the limit, and the pool recovers', async () => {
    const records = serviceDb('records', { max: 2, queryTimeoutMs: 1000 });
    await migrationDb('records').query('CREATE TABLE IF NOT EXISTS frozen (id int)');
    const runtime = await getContainerRuntimeClient();
    const postgres = runtime.container.getById(container!.getId());
    onTestFinished(async () => {
      await postgres.unpause().catch(() => undefined);
    });
    let paused = 0;

    await expect(
      records.transaction(async (tx) => {
        await tx.query('INSERT INTO frozen VALUES (1)');
        await postgres.pause();
        paused = Date.now();
        await tx.query('INSERT INTO frozen VALUES (2)');
      }),
    ).rejects.toMatchObject({ code: 'ETIMEDOUT', writeMayApply: false });
    expect(Date.now() - paused).toBeLessThan(2500);
    await expect(records.query('SELECT 1')).rejects.toMatchObject({
      name: 'DatabaseUnavailableError',
    });
    expect(records.pool.totalCount).toBe(0);

    await postgres.unpause();
    await expect(records.query('SELECT id FROM frozen')).resolves.toMatchObject({ rows: [] });
  });

  it('the outbox relay and the queue consumer carry on by themselves after a freeze', async () => {
    const busUrl = url('hub_bus', SYNTHETIC_TEST_PASSWORDS.HUB_BUS_DB_PASSWORD);
    const bus = (service: 'records' | 'notifications') =>
      new PgBossBus({ service, logger: silent, connectionString: busUrl });
    const recordsBus = bus('records');
    const notificationsBus = bus('notifications');
    await recordsBus.start();
    await notificationsBus.start();
    opened.push({ close: () => recordsBus.stop() }, { close: () => notificationsBus.stop() });

    const records = serviceDb('records', { queryTimeoutMs: 1000 });
    const notifications = serviceDb('notifications', { queryTimeoutMs: 1000 });
    const handled: string[] = [];
    const consumer = new EventConsumer('notifications', notifications, silent);
    consumer.on('records.record.deleted', (event) => {
      handled.push(event.id);
      return Promise.resolve();
    });
    await consumer.attach(notificationsBus);

    const enqueue = () =>
      records.transaction((tx) =>
        new Outbox('records').enqueue(tx, 'records.record.deleted', {
          recordId: 'records:task:4',
          recordType: 'task',
        }),
      );
    const runtime = await getContainerRuntimeClient();
    const postgres = runtime.container.getById(container!.getId());
    let frozen = false;
    const relay = new OutboxRelay(
      new PgOutboxStore(records),
      {
        publish: async (event) => {
          if (!frozen) {
            await postgres.pause();
            frozen = true;
          }
          await recordsBus.publish(event);
        },
      },
      silent,
      { pollIntervalMs: 200 },
    );
    onTestFinished(async () => {
      await postgres.unpause().catch(() => undefined);
      await relay.stop();
    });

    const first = await enqueue();
    relay.start();
    await expect.poll(() => frozen).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(handled).not.toContain(first.id);
    await postgres.unpause();

    await expect.poll(() => handled, { timeout: 30_000, interval: 250 }).toContain(first.id);
    const second = await enqueue();
    await expect.poll(() => handled, { timeout: 30_000, interval: 250 }).toContain(second.id);
  });

  it('a running service survives a Postgres restart', async () => {
    const uncaught = recordUncaughtErrors();
    const { config } = await createTestConfig('records', {
      database: { url: url('svc_records', SERVICES.records), schema: 'records' },
      bus: {
        url: url('hub_bus', SYNTHETIC_TEST_PASSWORDS.HUB_BUS_DB_PASSWORD),
        schema: 'pgboss',
      },
    });
    await migrate({ ...config, database: { url: recordsOwnerUrl(), schema: 'records' } });
    const lines: Record<string, unknown>[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
        callback();
      },
    });
    const moduleRef = await Test.createTestingModule({
      imports: [ServiceKitModule.forRoot({ config })],
    })
      .overrideProvider(LOGGER)
      .useValue(createLogger({ service: 'records', destination }))
      .compile();
    const app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    opened.push({ close: () => app.close() });
    const health = () => request(app.getHttpServer()).get('/healthz');
    await health().expect(200);

    const runtime = await getContainerRuntimeClient();
    const postgres = runtime.container.getById(container!.getId());
    const beforeStop = lines.length;
    await postgres.stop();
    for (let check = 0; check < 3; check += 1) {
      await health().expect(503);
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
    await postgres.start();
    await expect
      .poll(async () => (await health()).status, { timeout: 60_000, interval: 500 })
      .toBe(200);

    expect(uncaught).toEqual([]);
    const outage = lines
      .slice(beforeStop)
      .filter((line) => line['msg'] !== 'database connection lost');
    expect(outage.map((line) => line['msg'])).toEqual([
      'health check failed',
      'health checks recovered',
    ]);
    expect(JSON.stringify(outage)).not.toContain('stack');
    expect(JSON.stringify(outage)).not.toContain(container!.getHost());
    const lost = lines.filter((line) => line['msg'] === 'database connection lost');
    expect(lost.length).toBeGreaterThan(0);
    for (const line of lost) {
      expect(Object.keys(line).sort()).toEqual(['code', 'level', 'msg', 'service', 'time']);
      expect(line).toMatchObject({ level: 'warn', code: '57P01' });
    }
    const log = JSON.stringify(lines);
    expect(log).not.toContain('postgres://');
    for (const password of Object.values(SYNTHETIC_TEST_PASSWORDS)) {
      expect(log).not.toContain(password);
    }
  });
});
