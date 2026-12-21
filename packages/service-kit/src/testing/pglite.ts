import { PGlite } from '@electric-sql/pglite';
import {
  assertSchemaName,
  quoteIdent,
  type Database,
  type Queryable,
  type QueryResult,
} from '../db/database.js';

/**
 * A Database over PGlite (Postgres compiled to WebAssembly, in process, no Docker).
 * Use it to test SQL, migrations and outbox/consumer flows in `pnpm test`. It is one
 * session with one user: privileges between schemas are not exercised here — that is
 * what `test:integration` with a real Postgres is for.
 */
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

  // Like node-postgres: without parameters a query may hold several statements (simple
  // protocol, used by migrations); with parameters it is one prepared statement.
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
