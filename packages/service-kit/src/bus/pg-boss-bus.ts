import type { EventEnvelope } from '@hub/contracts';
import { PgBoss, type ConstructorOptions } from 'pg-boss';
import type { Logger } from '../logging/logger.js';
import {
  deadLetterQueueName,
  queueName,
  type DeliveryHandler,
  type EventBus,
  type SubscriptionOptions,
} from './event-bus.js';

export interface PgBossBusOptions {
  service: string;
  logger: Logger;
  connectionString?: string;
  schema?: string;
  boss?: PgBoss;
  bossOptions?: Partial<ConstructorOptions>;
}

const DEFAULT_RETRY_LIMIT = 10;

export class PgBossBus implements EventBus {
  readonly boss: PgBoss;
  private started = false;

  constructor(private readonly options: PgBossBusOptions) {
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
        ...options.bossOptions,
      });
    }
    this.boss.on('error', (error) => {
      options.logger.error({ err: error }, 'pg-boss error');
    });
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    await this.boss.start();
    await this.boss.createQueue(deadLetterQueueName(this.options.service), {
      retentionSeconds: 30 * 24 * 3600,
    });
    this.started = true;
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
    const name = queueName(this.options.service, eventType);
    await this.boss.createQueue(name, {
      retryLimit: options.retryLimit ?? DEFAULT_RETRY_LIMIT,
      retryDelay: 5,
      retryBackoff: true,
      retryDelayMax: 600,
      deadLetter: deadLetterQueueName(this.options.service),
    });
    await this.boss.subscribe(eventType, name);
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
}
