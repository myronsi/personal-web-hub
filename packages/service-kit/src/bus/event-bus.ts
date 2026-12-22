import type { EventPublisher } from '../outbox/outbox-relay.js';

export interface SubscriptionOptions {
  retryLimit?: number;
  concurrency?: number;
}

export type DeliveryHandler = (envelope: unknown) => Promise<void>;

export interface EventBus extends EventPublisher {
  start(): Promise<void>;
  stop(): Promise<void>;
  subscribe(
    eventType: string,
    handler: DeliveryHandler,
    options?: SubscriptionOptions,
  ): Promise<void>;
}

export function queueName(consumer: string, eventType: string): string {
  return `${consumer}/${eventType}`;
}

export function deadLetterQueueName(consumer: string): string {
  return `${consumer}/dead-letter`;
}
