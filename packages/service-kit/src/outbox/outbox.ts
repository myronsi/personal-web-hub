import {
  createEvent,
  type EventDataInput,
  type EventEnvelope,
  type EventType,
  type HubEventOf,
} from '@hub/contracts';
import { getRequestContext } from '../context/request-context.js';
import type { Queryable } from '../db/database.js';

/**
 * Writes events to the service's `outbox` table inside the caller's transaction
 * (ADR 006): the event exists if and only if the domain change was committed.
 */
export class Outbox {
  constructor(readonly service: string) {}

  /**
   * Validates and stores one event. Use the `tx` of the transaction that makes the change:
   *
   *   await db.transaction(async (tx) => {
   *     await tx.query('INSERT INTO notes ...');
   *     await outbox.enqueue(tx, 'records.record.created', { ... });
   *   });
   */
  async enqueue<TType extends EventType>(
    tx: Queryable,
    type: TType,
    data: EventDataInput<TType>,
    options: { occurredAt?: Date } = {},
  ): Promise<HubEventOf<TType>> {
    const traceparent = getRequestContext()?.traceparent;
    const event = createEvent(type, data, {
      source: this.service,
      ...(traceparent ? { traceparent } : {}),
      ...(options.occurredAt ? { occurredAt: options.occurredAt } : {}),
    });
    await insertOutboxRow(tx, event);
    return event;
  }
}

export async function insertOutboxRow(tx: Queryable, event: EventEnvelope): Promise<void> {
  await tx.query('INSERT INTO outbox (id, type, version, payload) VALUES ($1, $2, $3, $4)', [
    event.id,
    event.type,
    event.version,
    JSON.stringify(event),
  ]);
}
