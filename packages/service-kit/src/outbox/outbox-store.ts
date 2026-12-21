import type { EventEnvelope } from '@hub/contracts';
import type { Database, Queryable } from '../db/database.js';

export interface OutboxRow {
  id: string;
  type: string;
  payload: EventEnvelope;
  attempts: number;
}

/** A locked batch of pending rows; other relay instances skip them until commit. */
export interface OutboxBatch {
  readonly rows: readonly OutboxRow[];
  markSent(id: string): Promise<void>;
  markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void>;
}

export interface OutboxStore {
  /** Runs `fn` with up to `limit` pending rows locked; commits when it returns. */
  withPendingBatch<T>(limit: number, fn: (batch: OutboxBatch) => Promise<T>): Promise<T>;
  countPending(): Promise<number>;
  /** Deletes sent rows older than the given age. */
  purgeSent(olderThanSeconds: number): Promise<number>;
}

/** Postgres implementation over the service's `outbox` table. */
export class PgOutboxStore implements OutboxStore {
  constructor(private readonly db: Database) {}

  withPendingBatch<T>(limit: number, fn: (batch: OutboxBatch) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx: Queryable) => {
      const { rows } = await tx.query<{
        id: string;
        type: string;
        payload: EventEnvelope | string;
        attempts: number;
      }>(
        `SELECT id, type, payload, attempts FROM outbox
          WHERE sent_at IS NULL AND next_attempt_at <= now()
          ORDER BY created_at, id
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [limit],
      );
      return fn({
        rows: rows.map((row) => ({
          id: row.id,
          type: row.type,
          attempts: row.attempts,
          payload:
            typeof row.payload === 'string'
              ? (JSON.parse(row.payload) as EventEnvelope)
              : row.payload,
        })),
        markSent: async (id) => {
          await tx.query(
            'UPDATE outbox SET sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1',
            [id],
          );
        },
        markFailed: async (id, error, nextAttemptAt) => {
          await tx.query(
            'UPDATE outbox SET attempts = attempts + 1, last_error = $2, next_attempt_at = $3 WHERE id = $1',
            [id, error.slice(0, 1000), nextAttemptAt],
          );
        },
      });
    });
  }

  async countPending(): Promise<number> {
    const { rows } = await this.db.query<{ count: string | number }>(
      'SELECT count(*) AS count FROM outbox WHERE sent_at IS NULL',
    );
    return Number(rows[0]?.count ?? 0);
  }

  async purgeSent(olderThanSeconds: number): Promise<number> {
    const { rowCount } = await this.db.query(
      'DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < now() - make_interval(secs => $1)',
      [olderThanSeconds],
    );
    return rowCount ?? 0;
  }
}
