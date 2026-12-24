import {
  allEventSubscriptions,
  EVENT_SUBSCRIPTIONS,
  subscribedEventTypes,
  type EventEnvelope,
  type EventSubscriptionMap,
} from '@hub/contracts';
import { PgBoss, type ConstructorOptions, type JobWithMetadata, type Queue } from 'pg-boss';
import { connectionLostListener, DEFAULT_CONNECT_TIMEOUT_MS } from '../db/database.js';
import { connectionFailureCode, reachDatabase } from '../db/errors.js';
import type { Logger } from '../logging/logger.js';
import {
  deadLetterQueueName,
  jobQueueName,
  queueName,
  type DeliveryHandler,
  type EventBus,
  type JobHandler,
  type JobQueueStats,
  type JobScheduleOptions,
  type JobScheduler,
  type JobSendOptions,
  type JobWorkOptions,
  type QueueSnapshot,
  type SubscriptionOptions,
} from './event-bus.js';

export interface PgBossBusOptions {
  service: string;
  logger: Logger;
  connectionString?: string;
  schema?: string;
  boss?: PgBoss;
  bossOptions?: Partial<ConstructorOptions>;
  subscriptions?: EventSubscriptionMap;
  poolSize?: number;
  connectTimeoutMs?: number | undefined;
  now?: () => Date;
}

export const DEFAULT_BUS_POOL_SIZE = 4;
const EVENT_RETRY_LIMIT = 10;
const JOB_RETRY_LIMIT = 5;
const DEAD_LETTER_RETENTION_SECONDS = 30 * 24 * 3600;
export const MAX_COUNTED_JOBS = 10_000;

function eventQueueOptions(consumer: string, retryLimit = EVENT_RETRY_LIMIT): Omit<Queue, 'name'> {
  return {
    retryLimit,
    retryDelay: 5,
    retryBackoff: true,
    retryDelayMax: 600,
    deadLetter: deadLetterQueueName(consumer),
  };
}

function jobQueueOptions(service: string): Omit<Queue, 'name'> {
  return {
    retryLimit: JOB_RETRY_LIMIT,
    retryDelay: 30,
    retryBackoff: true,
    retryDelayMax: 3600,
    deadLetter: deadLetterQueueName(service),
  };
}

export class PgBossBus implements EventBus, JobScheduler {
  readonly boss: PgBoss;
  private started = false;
  private readonly subscriptions: EventSubscriptionMap;
  private readonly ownEventTypes: ReadonlySet<string>;
  private readonly ownQueues = new Set<string>();
  private readonly now: () => Date;

  constructor(private readonly options: PgBossBusOptions) {
    this.subscriptions = options.subscriptions ?? EVENT_SUBSCRIPTIONS;
    this.ownEventTypes = new Set(subscribedEventTypes(options.service, this.subscriptions));
    this.now = options.now ?? (() => new Date());
    if (options.boss) {
      this.boss = options.boss;
    } else {
      if (!options.connectionString) {
        throw new Error('PgBossBus needs a connectionString or a boss instance');
      }
      this.boss = new PgBoss({
        connectionString: options.connectionString,
        schema: options.schema ?? 'pgboss',
        application_name: `${options.service}-bus`,
        createSchema: false,
        max: options.poolSize ?? DEFAULT_BUS_POOL_SIZE,
        connectionTimeoutMillis: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
        ...options.bossOptions,
      });
    }
    const connectionLost = connectionLostListener(options.logger);
    this.boss.on('error', (error) => {
      if ('client' in error) {
        connectionLost(error);
        return;
      }
      const level = connectionFailureCode(error) ? 'debug' : 'error';
      options.logger[level]({ err: error }, 'pg-boss error');
    });
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    await this.boss.start();
    await this.applySubscriptionMap();
    this.started = true;
  }

  private async applySubscriptionMap(): Promise<void> {
    const pairs = allEventSubscriptions(this.subscriptions);
    const consumers = new Set([this.options.service, ...pairs.map((pair) => pair.consumer)]);
    for (const consumer of consumers) {
      await this.boss.createQueue(deadLetterQueueName(consumer), {
        retentionSeconds: DEAD_LETTER_RETENTION_SECONDS,
      });
    }
    for (const { consumer, type } of pairs) {
      const name = queueName(consumer, type);
      await this.boss.createQueue(name, eventQueueOptions(consumer));
      await this.boss.subscribe(type, name);
      if (consumer === this.options.service) {
        this.ownQueues.add(name);
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.started = false;
    await this.boss.stop({ graceful: true, timeout: 10_000 });
  }

  async publish(event: EventEnvelope): Promise<void> {
    await this.boss.publish(event.type, event, { id: event.id });
  }

  async subscribe(
    eventType: string,
    handler: DeliveryHandler,
    options: SubscriptionOptions = {},
  ): Promise<void> {
    if (!this.ownEventTypes.has(eventType)) {
      throw new Error(
        `${this.options.service} is not subscribed to ${eventType} in EVENT_SUBSCRIPTIONS`,
      );
    }
    const name = queueName(this.options.service, eventType);
    if (options.retryLimit !== undefined) {
      await this.boss.updateQueue(name, { retryLimit: options.retryLimit });
    }
    await this.boss.work<unknown>(
      name,
      { batchSize: 1, localConcurrency: options.concurrency ?? 1 },
      async (jobs) => {
        for (const job of jobs) {
          await handler(job.data);
        }
      },
    );
  }

  private async waitingJobs(name: string): Promise<JobWithMetadata[]> {
    return reachDatabase(this.boss.findJobs(name, { queued: true, limit: MAX_COUNTED_JOBS }));
  }

  async queueSnapshot(): Promise<QueueSnapshot> {
    const now = this.now();
    let queued = 0;
    let oldestReadySince: Date | undefined;
    for (const name of this.ownQueues) {
      for (const job of await this.waitingJobs(name)) {
        if (job.startAfter > now) {
          continue;
        }
        queued += 1;
        if (!oldestReadySince || job.startAfter < oldestReadySince) {
          oldestReadySince = job.startAfter;
        }
      }
    }
    return {
      queued,
      oldestQueuedAgeSeconds: oldestReadySince
        ? Math.max(0, Math.floor((now.getTime() - oldestReadySince.getTime()) / 1000))
        : null,
    };
  }

  private async jobQueue(job: string): Promise<string> {
    const name = jobQueueName(this.options.service, job);
    if (!this.ownQueues.has(name)) {
      await reachDatabase(this.boss.createQueue(name, jobQueueOptions(this.options.service)));
      this.ownQueues.add(name);
    }
    return name;
  }

  async send(job: string, data: object, options: JobSendOptions = {}): Promise<string | null> {
    const name = await this.jobQueue(job);
    const timing = {
      ...(options.startAfter !== undefined ? { startAfter: options.startAfter } : {}),
      ...(options.retryLimit !== undefined ? { retryLimit: options.retryLimit } : {}),
    };
    if (options.singletonKey === undefined) {
      return reachDatabase(this.boss.send(name, data, timing));
    }
    const result = await reachDatabase(
      this.boss.upsert(name, data, { ...timing, singletonKey: options.singletonKey }),
    );
    if (result.jobs[0]) {
      return result.jobs[0];
    }
    const [waiting] = await reachDatabase(
      this.boss.findJobs(name, { key: options.singletonKey, queued: true, limit: 1 }),
    );
    return waiting?.id ?? null;
  }

  async schedule(
    job: string,
    cron: string,
    data?: object,
    options: JobScheduleOptions = {},
  ): Promise<void> {
    const name = await this.jobQueue(job);
    await reachDatabase(
      this.boss.schedule(name, cron, data ?? null, {
        ...(options.tz !== undefined ? { tz: options.tz } : {}),
        ...(options.key !== undefined ? { key: options.key } : {}),
      }),
    );
  }

  async unschedule(job: string, key?: string): Promise<void> {
    await reachDatabase(this.boss.unschedule(jobQueueName(this.options.service, job), key));
  }

  async work<TData extends object>(
    job: string,
    handler: JobHandler<TData>,
    options: JobWorkOptions = {},
  ): Promise<void> {
    const name = await this.jobQueue(job);
    await this.boss.work<TData>(
      name,
      { batchSize: 1, localConcurrency: options.concurrency ?? 1 },
      async (jobs) => {
        for (const item of jobs) {
          await handler(item.data, { id: item.id });
        }
      },
    );
  }

  async cancel(job: string, id: string): Promise<void> {
    await reachDatabase(this.boss.cancel(jobQueueName(this.options.service, job), id));
  }

  async getQueueStats(job: string): Promise<JobQueueStats> {
    const name = jobQueueName(this.options.service, job);
    if (!(await reachDatabase(this.boss.getQueue(name)))) {
      return { queued: 0, active: 0, deferred: 0, failed: 0 };
    }
    const now = this.now();
    const waiting = await this.waitingJobs(name);
    const inState = async (state: 'active' | 'failed') =>
      (await reachDatabase(this.boss.findJobs(name, { where: { state }, limit: MAX_COUNTED_JOBS })))
        .length;
    return {
      queued: waiting.filter((item) => item.startAfter <= now).length,
      active: await inState('active'),
      deferred: waiting.filter((item) => item.startAfter > now).length,
      failed: await inState('failed'),
    };
  }
}
