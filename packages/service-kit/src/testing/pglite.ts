import { PGlite } from '@electric-sql/pglite';
import {
  assertSchemaName,
  quoteIdent,
  type Database,
  type Queryable,
  type QueryResult,
} from '../db/database.js';

export class PgliteDatabase implements Database {
  private constructor(
    readonly pg: PGlite,
    readonly schema: string,
  ) {}

  static async create(schema: string, pg: PGlite = new PGlite()): Promise<PgliteDatabase> {
    assertSchemaName(schema);
    await pg.exec(
      `CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}; CREATE SCHEMA IF NOT EXISTS extensions; SET search_path TO ${quoteIdent(schema)}, extensions;`,
    );
    return new PgliteDatabase(pg, schema);
  }

  private static wrap(runner: Pick<PGlite, 'query' | 'exec'>): Queryable {
    return {
      query: async <R extends object>(
        text: string,
        params?: readonly unknown[],
      ): Promise<QueryResult<R>> => {
        if (!params || params.length === 0) {
          const results = await runner.exec(text);
          const last = results.at(-1);
          return {
            rows: (last?.rows ?? []) as R[],
            rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
          };
        }
        const result = await runner.query<R>(text, [...params]);
        return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
      },
    };
  }

  query<R extends object = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<R>> {
    return PgliteDatabase.wrap(this.pg).query<R>(text, params);
  }

  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.pg.transaction((tx) => fn(PgliteDatabase.wrap(tx)));
  }

  async close(): Promise<void> {
    if (!this.pg.closed) {
      await this.pg.close();
    }
  }
}
