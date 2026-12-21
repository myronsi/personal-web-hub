import { createEvent } from '@hub/contracts';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import {
  EventConsumer,
  getRequestContext,
  runMigrations,
  serviceKitMigrations,
} from '../src/index.js';
import { InMemoryBus } from '../src/testing/index.js';
import { PgliteDatabase } from '../src/testing/pglite.js';

const silent = pino({ level: 'silent' });

async function setup() {
  const db = await PgliteDatabase.create('notifications');
  await runMigrations({
    db,
    migrations: [
      ...serviceKitMigrations,
      { id: '0001_reminders', sql: 'CREATE TABLE reminders (record_id text PRIMARY KEY);' },
    ],
  });
  return { db, consumer: new EventConsumer('notifications', db, silent) };
}

const created = () =>
  createEvent('records.record.created', {
    recordId: 'records:task:9',
    recordType: 'task',
    revision: 1,
    changedFields: ['dueAt'],
    createdBy: 'ai',
  });

describe('EventConsumer', () => {
  it('handles an event once and drops duplicates', async () => {
    const { db, consumer } = await setup();
    let calls = 0;
    consumer.on('records.record.created', async (event, tx) => {
      calls += 1;
      expect(getRequestContext()?.requestId).toBe(`event:${event.id}`);
      await tx.query('INSERT INTO reminders (record_id) VALUES ($1)', [event.data.recordId]);
    });
    const event = created();
    const raw = JSON.parse(JSON.stringify(event)) as unknown;

    expect(await consumer.consume(raw)).toBe('handled');
    expect(await consumer.consume(raw)).toBe('duplicate');
    expect(calls).toBe(1);
    expect((await db.query('SELECT * FROM reminders')).rows).toHaveLength(1);
    expect((await db.query('SELECT consumer, event_type FROM processed_events')).rows).toEqual([
      { consumer: 'notifications', event_type: 'records.record.created' },
    ]);
    await db.close();
  });

  it('rolls back the dedup row when the handler fails, so a retry runs again', async () => {
    const { db, consumer } = await setup();
    let attempts = 0;
    consumer.on('records.record.created', async (event, tx) => {
      attempts += 1;
      await tx.query('INSERT INTO reminders (record_id) VALUES ($1)', [event.data.recordId]);
      if (attempts === 1) {
        throw new Error('temporary failure');
      }
    });
    const event = created();
    await expect(consumer.consume(event)).rejects.toThrow('temporary failure');
    expect((await db.query('SELECT * FROM processed_events')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM reminders')).rows).toHaveLength(0);
    expect(await consumer.consume(event)).toBe('handled');
    expect((await db.query('SELECT * FROM reminders')).rows).toHaveLength(1);
    await db.close();
  });

  it('skips versions it does not handle and rejects malformed envelopes', async () => {
    const { db, consumer } = await setup();
    consumer.on('records.record.created', () => Promise.resolve(), { versions: [1] });
    expect(await consumer.consume({ ...created(), version: 2 })).toBe('skipped');
    expect(
      await consumer.consume(
        createEvent('records.record.deleted', { recordId: 'records:task:9', recordType: 'task' }),
      ),
    ).toBe('skipped');
    await expect(consumer.consume({ id: 'nope' })).rejects.toThrow();
    await db.close();
  });

  it('subscribes every handler on the bus', async () => {
    const { db, consumer } = await setup();
    const seen: string[] = [];
    consumer.on('records.record.created', (event) => {
      seen.push(event.id);
      return Promise.resolve();
    });
    expect(() => consumer.on('records.record.created', () => Promise.resolve())).toThrow(
      /already registered/,
    );
    const bus = new InMemoryBus();
    await consumer.attach(bus);
    const event = created();
    await bus.publish(event);
    await bus.publish(event);
    expect(seen).toEqual([event.id]);
    await db.close();
  });
});
