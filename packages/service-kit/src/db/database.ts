import { AsyncResource } from 'node:async_hooks';
import pg from 'pg';
import { SCHEMA_NAME_PATTERN } from '../config/config.js';
import type { Logger } from '../logging/logger.js';
import { DatabaseUnavailableError, reachDatabase } from './errors.js';

export const DEFAULT_CONNECT_TIMEOUT_MS = 3000;
export const DEFAULT_QUERY_TIMEOUT_MS = 5000;

export interface QueryResult<R> {
  rows: R[];
  rowCount: number | null;
}

export interface Queryable {
  query<R extends object = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<R>>;
}

export interface Database extends Queryable {
  readonly schema: string;
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function assertSchemaName(schema: string): void {
  if (!SCHEMA_NAME_PATTERN.test(schema)) {
    throw new Error(`"${schema}" is not a plain schema identifier`);
  }
}

export function connectionLostListener(logger: Logger) {
  return AsyncResource.bind((error: Error & { code?: string }) => {
    logger.warn({ code: error.code }, 'database connection lost');
  });
}

async function commit(client: pg.PoolClient): Promise<void> {
  try {
    await reachDatabase(client.query('COMMIT'));
  } catch (error) {
    throw error instanceof DatabaseUnavailableError
      ? new DatabaseUnavailableError(error.code, true)
      : error;
  }
}

export interface PgDatabaseOptions {
  connectionString: string;
  schema: string;
  logger: Logger;
  applicationName?: string;
  max?: number;
  statementTimeoutMs?: number;
  connectTimeoutMs?: number | undefined;
  queryTimeoutMs?: number | undefined;
}

export class PgDatabase implements Database {
  readonly pool: pg.Pool;

  constructor(readonly options: PgDatabaseOptions) {
    assertSchemaName(options.schema);
    this.pool = new pg.Pool({
      connectionString: options.connectionString,
      max: options.max ?? 10,
      connectionTimeoutMillis: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      query_timeout: options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS,
      application_name: options.applicationName ?? options.schema,
      options: `-c search_path=${options.schema},extensions -c statement_timeout=${options.statementTimeoutMs ?? 30_000}`,
    });
    this.pool.on('error', connectionLostListener(options.logger));
    this.pool.on('connect', (client) => {
      client.on('error', () => undefined);
    });
  }

  get schema(): string {
    return this.options.schema;
  }

  async query<R extends object = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<R>> {
    const result = await reachDatabase(
      this.pool.query<R & pg.QueryResultRow>(text, params as unknown[] | undefined),
    );
    return { rows: result.rows, rowCount: result.rowCount };
  }

  async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    const client = await reachDatabase(this.pool.connect());
    const tx: Queryable = {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- matches the generic Queryable signature
      query: async <R extends object>(text: string, params?: readonly unknown[]) => {
        const result = await reachDatabase(
          client.query<R & pg.QueryResultRow>(text, params as unknown[] | undefined),
        );
        return { rows: result.rows, rowCount: result.rowCount };
      },
    };
    let broken: Error | undefined;
    try {
      await reachDatabase(client.query('BEGIN'));
      const result = await fn(tx);
      await commit(client);
      return result;
    } catch (error) {
      if (error instanceof DatabaseUnavailableError) {
        broken = error;
      } else {
        await client.query('ROLLBACK').catch((failure: unknown) => {
          broken = failure as Error;
        });
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
