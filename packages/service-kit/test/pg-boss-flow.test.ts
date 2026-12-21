import { PGlite } from '@electric-sql/pglite';
import { fromPglite, PgBoss } from 'pg-boss';
import { pino } from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import {
  EventConsumer,
  Outbox,
  OutboxRelay,
  PgBossBus,
  PgOutboxStore,
  runMigrations,
  serviceKitMigrations,
} from '../src/index.js';
import { PgliteDatabase } from '../src/testing/pglite.js';

const silent = pino({ level: 'silent' });

// Three in-process Postgres instances stand in for: the records schema, the notifications
// schema and the shared pg-boss schema (separate connections in production).
const busPg = new PGlite();
const newBoss = () =>
  new PgBoss({
    db: fromPglite(busPg),
    schema: 'pgboss',
    supervise: false,
    schedule: false,
    useListenNotify: false,
  });

const cleanup: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const step of cleanup.reverse()) {
    await step();
  }
});

describe('outbox → pg-boss → idempotent consumer', () => {
  it('delivers an event once per subscriber, even when published twice', async () => {
    const recordsDb = await PgliteDatabase.create('records');
    await runMigrations({ db: recordsDb, migrations: serviceKitMigrations });
    const notificationsDb = await PgliteDatabase.create('notifications');
    await runMigrations({ db: notificationsDb, migrations: serviceKitMigrations });

    const recordsBus = new PgBossBus({ service: 'records', logger: silent, boss: newBoss() });
    const notificationsBus = new PgBossBus({
      service: 'notifications',
      logger: silent,
      boss: newBoss(),
    });
    await recordsBus.start();
    await notificationsBus.start();
    cleanup.push(
      () => recordsBus.stop(),
      () => notificationsBus.stop(),
      () => recordsDb.close(),
      () => notificationsDb.close(),
    );

    const handled: string[] = [];
    const consumer = new EventConsumer('notifications', notificationsDb, silent);
    consumer.on('records.record.created', (event) => {
      handled.push(event.id);
      return Promise.resolve();
    });
    await consumer.attach(notificationsBus);

    const subscriptions = await recordsBus.boss.getSubscriptions('records.record.created');
    expect(subscriptions.map((s) => s.name)).toEqual(['notifications/records.record.created']);

    const event = await recordsDb.transaction((tx) =>
      new Outbox('records').enqueue(tx, 'records.record.created', {
        recordId: 'records:task:1',
        recordType: 'task',
        revision: 1,
        changedFields: ['dueAt'],
        createdBy: 'user',
      }),
    );
    const relay = new OutboxRelay(new PgOutboxStore(recordsDb), recordsBus, silent);
    expect(await relay.relayOnce()).toEqual({ sent: 1, failed: 0 });

    await expect.poll(() => handled.length, { timeout: 15_000, interval: 200 }).toBe(1);
    expect(handled).toEqual([event.id]);

    // A second publish of the same event (e.g. the relay crashed before marking it sent).
    await recordsBus.publish(event);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(handled).toEqual([event.id]);
    const processed = await notificationsDb.query('SELECT event_id FROM processed_events');
    expect(processed.rows).toHaveLength(1);
  }, 60_000);
});
