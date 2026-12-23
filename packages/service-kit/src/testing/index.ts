import type { EventEnvelope } from '@hub/contracts';
import type { JWK } from 'jose';
import { generateServiceKeyPair, type ServiceKeyPair } from '../auth/keys.js';
import { TokenIssuer } from '../auth/token-issuer.js';
import {
  JOB_NAME_PATTERN,
  type DeliveryHandler,
  type EventBus,
  type JobHandler,
  type JobQueueStats,
  type JobScheduleOptions,
  type JobScheduler,
  type JobSendOptions,
  type QueueSnapshot,
  type SubscriptionOptions,
} from '../bus/event-bus.js';
import type { ServiceConfig } from '../config/config.js';
import type { Database, Queryable, QueryResult } from '../db/database.js';

export async function createTestKeys(services: readonly string[] = ['auth']): Promise<{
  pairs: Record<string, ServiceKeyPair>;
  trusted: Record<string, JWK>;
}> {
  const names = services.includes('auth') ? services : ['auth', ...services];
  const pairs: Record<string, ServiceKeyPair> = {};
  for (const name of names) {
    pairs[name] = await generateServiceKeyPair();
  }
  const trusted = Object.fromEntries(
    Object.entries(pairs).map(([name, pair]) => [name, pair.publicJwk]),
  );
  return { pairs, trusted };
}

export async function createTestConfig(
  service: string,
  overrides: Partial<ServiceConfig> = {},
): Promise<{
  config: ServiceConfig;
  pairs: Record<string, ServiceKeyPair>;
}> {
  const { pairs, trusted } = await createTestKeys([service, 'auth', 'ai']);
  const own = pairs[service];
  if (!own) {
    throw new Error('unreachable');
  }
  const config: ServiceConfig = {
    service,
    version: '0.0.0-test',
    nodeEnv: 'test',
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    database: {
      url: 'postgres://test:test@127.0.0.1:1/test',
      schema: service.replaceAll('-', '_'),
    },
    bus: { url: 'postgres://test:test@127.0.0.1:1/test', schema: 'pgboss' },
    keys: {
      privateJwk: own.privateJwk as ServiceConfig['keys']['privateJwk'],
      trusted: trusted as ServiceConfig['keys']['trusted'],
    },
    ...overrides,
  };
  return { config, pairs };
}

export async function forwardAuthHeaders(
  authPair: ServiceKeyPair,
  identity: { userId: string; deviceId?: string },
): Promise<Record<string, string>> {
  const issuer = await TokenIssuer.create('auth', authPair.privateJwk);
  const assertion = await issuer.issueIdentityAssertion(identity);
  return {
    'x-hub-user-id': identity.userId,
    ...(identity.deviceId ? { 'x-hub-device-id': identity.deviceId } : {}),
    'x-hub-identity': assertion,
  };
}

export async function serviceAuthHeaders(
  callerPair: ServiceKeyPair,
  caller: string,
  target: string,
  scopes: string[] = [],
): Promise<Record<string, string>> {
  const issuer = await TokenIssuer.create(caller, callerPair.privateJwk);
  return {
    authorization: `Bearer ${await issuer.issueServiceToken({ audience: target, scopes })}`,
  };
}

export interface InMemoryJob {
  id: string;
  job: string;
  data: object;
  options: JobSendOptions;
  state: 'queued' | 'completed' | 'failed' | 'cancelled';
}

export interface InMemorySchedule {
  job: string;
  cron: string;
  data: object | undefined;
  options: JobScheduleOptions;
}

export class InMemoryBus implements EventBus, JobScheduler {
  readonly published: EventEnvelope[] = [];
  readonly jobs: InMemoryJob[] = [];
  readonly schedules = new Map<string, InMemorySchedule>();
  private readonly handlers = new Map<string, DeliveryHandler>();
  private readonly workers = new Map<string, JobHandler<object>>();
  private nextJobId = 1;

  start(): Promise<void> {
    return Promise.resolve();
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
  async publish(event: EventEnvelope): Promise<void> {
    this.published.push(event);
    await this.handlers.get(event.type)?.(structuredClone(event));
  }
  subscribe(
    eventType: string,
    handler: DeliveryHandler,
    _options?: SubscriptionOptions,
  ): Promise<void> {
    this.handlers.set(eventType, handler);
    return Promise.resolve();
  }

  queueSnapshot(): Promise<QueueSnapshot> {
    const queued = this.jobs.filter((job) => job.state === 'queued').length;
    return Promise.resolve({ queued, oldestQueuedAgeSeconds: queued > 0 ? 0 : null });
  }

  private checkJobName(job: string): void {
    if (!JOB_NAME_PATTERN.test(job)) {
      throw new Error(`Invalid job name: ${job}`);
    }
  }

  async send(job: string, data: object, options: JobSendOptions = {}): Promise<string | null> {
    this.checkJobName(job);
    const waitingWithKey =
      options.singletonKey === undefined
        ? undefined
        : this.jobs.find(
            (existing) =>
              existing.job === job &&
              existing.state === 'queued' &&
              existing.options.singletonKey === options.singletonKey,
          );
    if (waitingWithKey) {
      waitingWithKey.data = structuredClone(data);
      waitingWithKey.options = options;
      return waitingWithKey.id;
    }
    const entry: InMemoryJob = {
      id: `job-${this.nextJobId++}`,
      job,
      data: structuredClone(data),
      options,
      state: 'queued',
    };
    this.jobs.push(entry);
    if (options.startAfter === undefined) {
      await this.runJob(entry);
    }
    return entry.id;
  }

  async runPendingJobs(job?: string): Promise<number> {
    const pending = this.jobs.filter(
      (entry) => entry.state === 'queued' && (job === undefined || entry.job === job),
    );
    for (const entry of pending) {
      await this.runJob(entry);
    }
    return pending.length;
  }

  private async runJob(entry: InMemoryJob): Promise<void> {
    const worker = this.workers.get(entry.job);
    if (!worker || entry.state !== 'queued') {
      return;
    }
    try {
      await worker(structuredClone(entry.data), { id: entry.id });
      entry.state = 'completed';
    } catch {
      entry.state = 'failed';
    }
  }

  schedule(
    job: string,
    cron: string,
    data?: object,
    options: JobScheduleOptions = {},
  ): Promise<void> {
    this.checkJobName(job);
    this.schedules.set(`${job}:${options.key ?? ''}`, { job, cron, data, options });
    return Promise.resolve();
  }

  unschedule(job: string, key?: string): Promise<void> {
    this.schedules.delete(`${job}:${key ?? ''}`);
    return Promise.resolve();
  }

  async work<TData extends object>(job: string, handler: JobHandler<TData>): Promise<void> {
    this.checkJobName(job);
    this.workers.set(job, handler as JobHandler<object>);
    await this.runPendingJobs(job);
  }

  cancel(job: string, id: string): Promise<void> {
    const entry = this.jobs.find((candidate) => candidate.job === job && candidate.id === id);
    if (entry?.state === 'queued') {
      entry.state = 'cancelled';
    }
    return Promise.resolve();
  }

  getQueueStats(job: string): Promise<JobQueueStats> {
    const ofJob = this.jobs.filter((entry) => entry.job === job);
    return Promise.resolve({
      queued: ofJob.filter((entry) => entry.state === 'queued' && !entry.options.startAfter).length,
      active: 0,
      deferred: ofJob.filter((entry) => entry.state === 'queued' && entry.options.startAfter)
        .length,
      failed: ofJob.filter((entry) => entry.state === 'failed').length,
    });
  }
}

export interface RecordedQuery {
  text: string;
  params: readonly unknown[];
  inTransaction: boolean;
}

export class RecordingDatabase implements Database {
  readonly queries: RecordedQuery[] = [];
  transactions = 0;
  closed = false;

  constructor(
    readonly schema = 'test',
    private readonly respond: (
      text: string,
      params: readonly unknown[],
    ) => QueryResult<object> = () => ({ rows: [], rowCount: 0 }),
  ) {}

  private run<R extends object>(
    text: string,
    params: readonly unknown[] = [],
    inTransaction = false,
  ): Promise<QueryResult<R>> {
    this.queries.push({ text, params, inTransaction });
    return Promise.resolve(this.respond(text, params) as QueryResult<R>);
  }

  query<R extends object = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<R>> {
    return this.run<R>(text, params);
  }

  async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    this.transactions += 1;
    return fn({
      query: <R extends object>(text: string, params?: readonly unknown[]) =>
        this.run<R>(text, params, true),
    });
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}
