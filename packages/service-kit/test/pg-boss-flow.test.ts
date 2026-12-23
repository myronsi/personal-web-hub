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
    expect(subscriptions.map((s) => s.name).sort()).toEqual([
      'ai/records.record.created',
      'notifications/records.record.created',
    ]);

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

    await recordsBus.publish(event);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(handled).toEqual([event.id]);
    const processed = await notificationsDb.query('SELECT event_id FROM processed_events');
    expect(processed.rows).toHaveLength(1);
  }, 60_000);
});

describe('subscription map applied at bus start', () => {
  it('keeps an event for a consumer that has never run, and reports it as queued', async () => {
    const recordsDb = await PgliteDatabase.create('records');
    await runMigrations({ db: recordsDb, migrations: serviceKitMigrations });
    const recordsBus = new PgBossBus({ service: 'records', logger: silent, boss: newBoss() });
    await recordsBus.start();
    cleanup.push(
      () => recordsBus.stop(),
      () => recordsDb.close(),
    );

    const event = await recordsDb.transaction((tx) =>
      new Outbox('records').enqueue(tx, 'records.record.updated', {
        recordId: 'records:task:2',
        recordType: 'task',
        revision: 2,
        changedFields: ['title'],
        updatedBy: 'user',
      }),
    );
    const relay = new OutboxRelay(new PgOutboxStore(recordsDb), recordsBus, silent);
    expect(await relay.relayOnce()).toEqual({ sent: 1, failed: 0 });

    const aiDb = await PgliteDatabase.create('ai');
    await runMigrations({ db: aiDb, migrations: serviceKitMigrations });
    const aiBus = new PgBossBus({ service: 'ai', logger: silent, boss: newBoss() });
    await aiBus.start();
    cleanup.push(
      () => aiBus.stop(),
      () => aiDb.close(),
    );
    const waiting = await aiBus.queueSnapshot();
    expect(waiting.queued).toBeGreaterThanOrEqual(1);
    expect(waiting.oldestQueuedAgeSeconds).not.toBeNull();

    const handled: string[] = [];
    const consumer = new EventConsumer('ai', aiDb, silent);
    consumer.onMatching('records.record.*', (received) => {
      handled.push(received.id);
      return Promise.resolve();
    });
    await consumer.attach(aiBus);
    await expect
      .poll(() => handled.includes(event.id), { timeout: 15_000, interval: 200 })
      .toBe(true);
  }, 60_000);

  it('refuses to work a queue the map does not give to the service', async () => {
    const authBus = new PgBossBus({ service: 'auth', logger: silent, boss: newBoss() });
    await authBus.start();
    cleanup.push(() => authBus.stop());
    await expect(
      authBus.subscribe('records.record.created', () => Promise.resolve()),
    ).rejects.toThrow(/not subscribed to records.record.created/);
  });
});

describe('background jobs on pg-boss', () => {
  it('runs jobs in <service>/job/<name> queues with singleton keys, delays and cancel', async () => {
    const bus = new PgBossBus({ service: 'notifications', logger: silent, boss: newBoss() });
    await bus.start();
    cleanup.push(() => bus.stop());

    const id = await bus.send('reminder.fire', { reminderId: 'r-1' }, { singletonKey: 'r-1' });
    expect(id).toBeTruthy();
    expect(
      await bus.send(
        'reminder.fire',
        { reminderId: 'r-1', note: 'moved' },
        { singletonKey: 'r-1' },
      ),
    ).toBe(id);
    const later = await bus.send(
      'reminder.fire',
      { reminderId: 'r-2' },
      { startAfter: new Date(Date.now() + 3_600_000) },
    );
    expect(later).toBeTruthy();
    expect(await bus.getQueueStats('reminder.fire')).toMatchObject({ queued: 1, deferred: 1 });
    await bus.cancel('reminder.fire', later!);

    const seen: string[] = [];
    await bus.work<{ reminderId: string }>('reminder.fire', (data, job) => {
      seen.push(`${data.reminderId}:${job.id}`);
      return Promise.resolve();
    });
    await expect.poll(() => seen, { timeout: 15_000, interval: 200 }).toEqual([`r-1:${id!}`]);
    expect(await bus.boss.getQueue('notifications/job/reminder.fire')).not.toBeNull();
  }, 60_000);

  it('stores and removes cron schedules', async () => {
    const bus = new PgBossBus({ service: 'ai', logger: silent, boss: newBoss() });
    await bus.start();
    cleanup.push(() => bus.stop());
    await bus.schedule('digest.daily', '0 7 * * *', { kind: 'daily' }, { tz: 'Europe/Berlin' });
    const schedules = await bus.boss.getSchedules('ai/job/digest.daily');
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({ cron: '0 7 * * *', timezone: 'Europe/Berlin' });
    await bus.unschedule('digest.daily');
    expect(await bus.boss.getSchedules('ai/job/digest.daily')).toHaveLength(0);
  }, 60_000);

  it('refuses job names that could reach another queue', async () => {
    const bus = new PgBossBus({ service: 'ai', logger: silent, boss: newBoss() });
    await expect(bus.send('../records', {})).rejects.toThrow(/Invalid job name/);
  });
});
