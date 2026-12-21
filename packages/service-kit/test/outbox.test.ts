import type { EventDataInput, EventEnvelope } from '@hub/contracts';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import {
  Outbox,
  OutboxRelay,
  PgOutboxStore,
  retryDelayMs,
  runMigrations,
  runWithRequestContext,
  serviceKitMigrations,
  type EventPublisher,
} from '../src/index.js';
import { PgliteDatabase } from '../src/testing/pglite.js';

const silent = pino({ level: 'silent' });
const data: EventDataInput<'records.record.created'> = {
  recordId: 'records:note:1',
  recordType: 'note',
  revision: 1,
  changedFields: ['title'],
  createdBy: 'user',
};

async function setup() {
  const db = await PgliteDatabase.create('records');
  await runMigrations({ db, migrations: serviceKitMigrations });
  return { db, outbox: new Outbox('records'), store: new PgOutboxStore(db) };
}

class FakePublisher implements EventPublisher {
  readonly published: EventEnvelope[] = [];
  failuresLeft = 0;
  publish(event: EventEnvelope): Promise<void> {
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      return Promise.reject(new Error('bus unavailable'));
    }
    this.published.push(event);
    return Promise.resolve();
  }
}

describe('Outbox', () => {
  it('stores the event in the same transaction as the change', async () => {
    const { db, outbox, store } = await setup();
    await db.query('CREATE TABLE notes (id int PRIMARY KEY)');
    const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const event = await runWithRequestContext({ requestId: 'r1', traceparent }, () =>
      db.transaction(async (tx) => {
        await tx.query('INSERT INTO notes VALUES (1)');
        return outbox.enqueue(tx, 'records.record.created', data);
      }),
    );
    expect(event.traceparent.slice(0, 35)).toBe(traceparent.slice(0, 35));
    const { rows } = await db.query<{ id: string; type: string; payload: EventEnvelope }>(
      'SELECT id, type, payload FROM outbox',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: event.id, type: 'records.record.created' });
    expect(rows[0]?.payload).toEqual(event);
    expect(await store.countPending()).toBe(1);
    await db.close();
  });

  it('stores nothing when the transaction rolls back', async () => {
    const { db, outbox, store } = await setup();
    await expect(
      db.transaction(async (tx) => {
        await outbox.enqueue(tx, 'records.record.created', data);
        throw new Error('domain write failed');
      }),
    ).rejects.toThrow('domain write failed');
    expect(await store.countPending()).toBe(0);
    await db.close();
  });

  it('refuses events of another service and invalid data', async () => {
    const { db, outbox } = await setup();
    await expect(
      db.transaction((tx) =>
        outbox.enqueue(tx, 'auth.login.failed', { method: 'totp', reason: 'invalid_code' }),
      ),
    ).rejects.toThrow(/must be published by auth/);
    await expect(
      db.transaction((tx) =>
        // @ts-expect-error — missing required fields
        outbox.enqueue(tx, 'records.record.created', { recordId: 'records:note:1' }),
      ),
    ).rejects.toThrow();
    await db.close();
  });
});

describe('OutboxRelay', () => {
  it('publishes pending events in order and marks them sent', async () => {
    const { db, outbox, store } = await setup();
    const first = await db.transaction((tx) => outbox.enqueue(tx, 'records.record.created', data));
    const second = await db.transaction((tx) =>
      outbox.enqueue(tx, 'records.record.deleted', {
        recordId: 'records:note:1',
        recordType: 'note',
      }),
    );
    const publisher = new FakePublisher();
    const relay = new OutboxRelay(store, publisher, silent);

    expect(await relay.relayOnce()).toEqual({ sent: 2, failed: 0 });
    expect(publisher.published.map((event) => event.id)).toEqual([first.id, second.id]);
    expect(await store.countPending()).toBe(0);
    expect(await relay.relayOnce()).toEqual({ sent: 0, failed: 0 });
    await db.close();
  });

  it('records failures and retries later with backoff', async () => {
    const { db, outbox, store } = await setup();
    await db.transaction((tx) => outbox.enqueue(tx, 'records.record.created', data));
    const publisher = new FakePublisher();
    publisher.failuresLeft = 1;
    let now = new Date('2026-01-01T00:00:00Z');
    const relay = new OutboxRelay(store, publisher, silent, {
      now: () => now,
      random: () => 0.5,
      retryBaseMs: 1000,
    });

    expect(await relay.relayOnce()).toEqual({ sent: 0, failed: 1 });
    const { rows } = await db.query<{
      attempts: number;
      last_error: string;
      next_attempt_at: Date;
    }>('SELECT attempts, last_error, next_attempt_at FROM outbox');
    expect(rows[0]).toMatchObject({ attempts: 1, last_error: 'bus unavailable' });
    expect(new Date(rows[0]!.next_attempt_at).toISOString()).toBe('2026-01-01T00:00:01.000Z');

    // The retry time (in 2026) is in the past for the database clock, so the next run retries.
    now = new Date();
    expect(await relay.relayOnce()).toEqual({ sent: 1, failed: 0 });
    expect(publisher.published).toHaveLength(1);
    await db.close();
  });

  it('does not pick rows whose retry time is in the future', async () => {
    const { db, outbox, store } = await setup();
    await db.transaction((tx) => outbox.enqueue(tx, 'records.record.created', data));
    await db.query("UPDATE outbox SET next_attempt_at = now() + interval '1 hour'");
    expect(await new OutboxRelay(store, new FakePublisher(), silent).relayOnce()).toEqual({
      sent: 0,
      failed: 0,
    });
    await db.close();
  });

  it('purges old sent rows', async () => {
    const { db, outbox, store } = await setup();
    await db.transaction((tx) => outbox.enqueue(tx, 'records.record.created', data));
    await new OutboxRelay(store, new FakePublisher(), silent).relayOnce();
    await db.query("UPDATE outbox SET sent_at = now() - interval '8 days'");
    expect(await store.purgeSent(7 * 24 * 3600)).toBe(1);
    await db.close();
  });

  it('runs in the background and stops cleanly', async () => {
    const { db, outbox, store } = await setup();
    const publisher = new FakePublisher();
    const relay = new OutboxRelay(store, publisher, silent, { pollIntervalMs: 20 });
    relay.start();
    await db.transaction((tx) => outbox.enqueue(tx, 'records.record.created', data));
    relay.wake();
    await expect.poll(() => publisher.published.length, { timeout: 5000 }).toBe(1);
    await relay.stop();
    await db.close();
  });
});

describe('retryDelayMs', () => {
  it('doubles per attempt, adds bounded jitter and caps', () => {
    expect(retryDelayMs(1, 1000, 60_000, () => 0.5)).toBe(1000);
    expect(retryDelayMs(3, 1000, 60_000, () => 0.5)).toBe(4000);
    expect(retryDelayMs(3, 1000, 60_000, () => 0)).toBe(3200);
    expect(retryDelayMs(3, 1000, 60_000, () => 1)).toBe(4800);
    expect(retryDelayMs(30, 1000, 60_000, () => 1)).toBe(60_000);
  });
});
