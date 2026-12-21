import type { EventPublisher } from '../outbox/outbox-relay.js';

export interface SubscriptionOptions {
  /** How many times a failing event is retried before it goes to the dead-letter queue. */
  retryLimit?: number;
  /** Parallel handlers for this queue in one process. */
  concurrency?: number;
}

/** Delivers one raw envelope to a consumer; throwing makes the bus retry it. */
export type DeliveryHandler = (envelope: unknown) => Promise<void>;

/**
 * Event transport. First version: pg-boss queues in Postgres, one queue per
 * (consumer service, event type); later NATS JetStream behind the same interface.
 */
export interface EventBus extends EventPublisher {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Subscribes this service to `eventType` and starts handling deliveries. */
  subscribe(
    eventType: string,
    handler: DeliveryHandler,
    options?: SubscriptionOptions,
  ): Promise<void>;
}

/** Queue of a consumer for one event type, e.g. `notifications/records.record.created`. */
export function queueName(consumer: string, eventType: string): string {
  return `${consumer}/${eventType}`;
}

export function deadLetterQueueName(consumer: string): string {
  return `${consumer}/dead-letter`;
}
