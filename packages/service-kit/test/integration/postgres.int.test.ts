/* eslint-disable no-console -- explains why the suite is skipped */
import { fileURLToPath } from 'node:url';
import {
  GenericContainer,
  getContainerRuntimeClient,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EventConsumer,
  Outbox,
  OutboxRelay,
  PgBossBus,
  PgDatabase,
  PgOutboxStore,
  runMigrations,
  serviceKitMigrations,
} from '../../src/index.js';

// Runs the real infrastructure/postgres init script in the image used by compose.yaml and
// checks the boundaries it promises. Needs a Docker daemon; skipped otherwise.
const IMAGE = 'pgvector/pgvector:0.8.7-pg18-trixie';
const initScript = fileURLToPath(
  new URL('../../../../infrastructure/postgres/init/10-hub-schemas.sh', import.meta.url),
);
// Synthetic, throw-away passwords for a container that lives only during this test.
const PASSWORDS = {
  POSTGRES_PASSWORD: 'admin-test-only',
  HUB_BUS_DB_PASSWORD: 'bus-test-only',
  AUTH_DB_PASSWORD: 'auth-test-only',
  AI_DB_PASSWORD: 'ai-test-only',
  RECORDS_DB_PASSWORD: 'records-test-only',
  NOTIFICATIONS_DB_PASSWORD: 'notifications-test-only',
};

async function dockerAvailable(): Promise<boolean> {
  try {
    await getContainerRuntimeClient();
    return true;
  } catch {
    return false;
  }
}

const docker = await dockerAvailable();
if (!docker) {
  console.warn(
    '[test:integration] No Docker daemon found: Postgres integration tests are skipped.',
  );
}

const silent = pino({ level: 'silent' });

describe.skipIf(!docker)('Postgres init script and service-kit against real Postgres', () => {
  let container: StartedTestContainer | undefined;
  let url: (user: string, password: string) => string;
  const opened: { close(): Promise<void> }[] = [];

  beforeAll(async () => {
    container = await new GenericContainer(IMAGE)
      .withEnvironment({ ...PASSWORDS, POSTGRES_USER: 'hub_admin', POSTGRES_DB: 'hub' })
      .withCopyFilesToContainer([
        {
          source: initScript,
          target: '/docker-entrypoint-initdb.d/10-hub-schemas.sh',
          mode: 0o755,
        },
      ])
      .withExposedPorts(5432)
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .start();
    const started = container;
    const host = started.getHost();
    const port = started.getMappedPort(5432);
    url = (user, password) => `postgres://${user}:${password}@${host}:${port}/hub`;
  });

  afterAll(async () => {
    for (const resource of opened.reverse()) {
      await resource.close().catch(() => undefined);
    }
    await container?.stop();
  });

  function serviceDb(service: keyof typeof SERVICES): PgDatabase {
    const db = new PgDatabase({
      connectionString: url(`svc_${service}`, SERVICES[service]),
      schema: service,
      max: 2,
    });
    opened.push(db);
    return db;
  }
  const SERVICES = {
    auth: PASSWORDS.AUTH_DB_PASSWORD,
    ai: PASSWORDS.AI_DB_PASSWORD,
    records: PASSWORDS.RECORDS_DB_PASSWORD,
    notifications: PASSWORDS.NOTIFICATIONS_DB_PASSWORD,
  };

  it('each service migrates only its own schema', async () => {
    for (const service of Object.keys(SERVICES) as (keyof typeof SERVICES)[]) {
      const applied = await runMigrations({
        db: serviceDb(service),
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
      db: records,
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
    const busUrl = url('hub_bus', PASSWORDS.HUB_BUS_DB_PASSWORD);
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
});
