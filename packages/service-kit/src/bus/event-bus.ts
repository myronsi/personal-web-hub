import type { EventPublisher } from '../outbox/outbox-relay.js';

export interface SubscriptionOptions {
  retryLimit?: number;
  concurrency?: number;
}

export type DeliveryHandler = (envelope: unknown) => Promise<void>;

export interface QueueSnapshot {
  queued: number;
  oldestQueuedAgeSeconds: number | null;
}

export interface EventBus extends EventPublisher {
  start(): Promise<void>;
  stop(): Promise<void>;
  subscribe(
    eventType: string,
    handler: DeliveryHandler,
    options?: SubscriptionOptions,
  ): Promise<void>;
  queueSnapshot(): Promise<QueueSnapshot>;
}

export interface JobSendOptions {
  startAfter?: Date | number;
  singletonKey?: string;
  retryLimit?: number;
}

export interface JobScheduleOptions {
  tz?: string;
  key?: string;
}

export interface JobWorkOptions {
  concurrency?: number;
}

export interface JobContext {
  id: string;
}

export type JobHandler<TData> = (data: TData, job: JobContext) => Promise<void>;

export interface JobQueueStats {
  queued: number;
  active: number;
  deferred: number;
  failed: number;
}

export interface JobScheduler {
  send(job: string, data: object, options?: JobSendOptions): Promise<string | null>;
  schedule(job: string, cron: string, data?: object, options?: JobScheduleOptions): Promise<void>;
  unschedule(job: string, key?: string): Promise<void>;
  work<TData extends object>(
    job: string,
    handler: JobHandler<TData>,
    options?: JobWorkOptions,
  ): Promise<void>;
  cancel(job: string, id: string): Promise<void>;
  getQueueStats(job: string): Promise<JobQueueStats>;
}

export const JOB_NAME_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;

export function queueName(consumer: string, eventType: string): string {
  return `${consumer}/${eventType}`;
}

export function deadLetterQueueName(consumer: string): string {
  return `${consumer}/dead-letter`;
}

export function jobQueueName(service: string, job: string): string {
  if (!JOB_NAME_PATTERN.test(job)) {
    throw new Error(`Invalid job name: ${job}`);
  }
  return `${service}/job/${job}`;
}
