import {
  createEvent,
  type EventDataInput,
  type EventEnvelope,
  type EventType,
  type HubEventOf,
} from '@hub/contracts';
import { getRequestContext } from '../context/request-context.js';
import type { Queryable } from '../db/database.js';

export class Outbox {
  constructor(readonly service: string) {}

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
