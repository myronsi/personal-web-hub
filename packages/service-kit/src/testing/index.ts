import type { EventEnvelope } from '@hub/contracts';
import type { JWK } from 'jose';
import { generateServiceKeyPair, type ServiceKeyPair } from '../auth/keys.js';
import { TokenIssuer } from '../auth/token-issuer.js';
import type { DeliveryHandler, EventBus, SubscriptionOptions } from '../bus/event-bus.js';
import type { ServiceConfig } from '../config/config.js';
import type { Database, Queryable, QueryResult } from '../db/database.js';

/** Key pairs for the given services plus the `trusted` map every service would get. */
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

/** A complete ServiceConfig for tests; URLs point nowhere and keys are generated. */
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

/** Headers Traefik would add after ForwardAuth, signed with the given auth key. */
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

/** `Authorization` header of an internal call from `caller` to `target`. */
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

/** In-process bus: records published events and delivers them to subscribed handlers. */
export class InMemoryBus implements EventBus {
  readonly published: EventEnvelope[] = [];
  private readonly handlers = new Map<string, DeliveryHandler>();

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
}

export interface RecordedQuery {
  text: string;
  params: readonly unknown[];
  inTransaction: boolean;
}

/**
 * Fake Database that records SQL and answers through `respond` (default: no rows).
 * Good for controller tests; use `createPgliteDatabase` to run real SQL.
 */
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
