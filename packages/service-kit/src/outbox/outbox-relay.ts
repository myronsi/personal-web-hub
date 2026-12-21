import type { EventEnvelope } from '@hub/contracts';
import type { Logger } from '../logging/logger.js';
import type { OutboxStore } from './outbox-store.js';

/** Where the relay hands events: pg-boss now, JetStream later (ADR 017). */
export interface EventPublisher {
  publish(event: EventEnvelope): Promise<void>;
}

export interface OutboxRelayOptions {
  batchSize?: number;
  /** Pause between polls when the outbox is empty. */
  pollIntervalMs?: number;
  /** First retry delay; doubles per attempt. */
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Sent rows older than this are deleted (default 7 days). */
  retentionSeconds?: number;
  /** How often to purge sent rows (default hourly). */
  purgeIntervalMs?: number;
  now?: () => Date;
  random?: () => number;
}

/** Exponential backoff with ±20 % jitter, capped. `attempt` starts at 1. */
export function retryDelayMs(
  attempt: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = 1 + (random() * 0.4 - 0.2);
  return Math.round(Math.min(maxMs, exponential * jitter));
}

/**
 * Background worker: reads pending outbox rows, publishes each event, marks it sent;
 * on failure records the error and retries later with backoff. Rows are never dropped:
 * a growing pending count is a health signal (category B).
 */
export class OutboxRelay {
  private readonly options: Required<OutboxRelayOptions>;
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private active: Promise<void> | undefined;
  private lastPurge = 0;

  constructor(
    private readonly store: OutboxStore,
    private readonly publisher: EventPublisher,
    private readonly logger: Logger,
    options: OutboxRelayOptions = {},
  ) {
    this.options = {
      batchSize: options.batchSize ?? 50,
      pollIntervalMs: options.pollIntervalMs ?? 1000,
      retryBaseMs: options.retryBaseMs ?? 1000,
      retryMaxMs: options.retryMaxMs ?? 5 * 60_000,
      retentionSeconds: options.retentionSeconds ?? 7 * 24 * 3600,
      purgeIntervalMs: options.purgeIntervalMs ?? 3600_000,
      now: options.now ?? (() => new Date()),
      random: options.random ?? Math.random,
    };
  }

  /** Publishes one batch. Returns how many rows were sent and failed. */
  async relayOnce(): Promise<{ sent: number; failed: number }> {
    return this.store.withPendingBatch(this.options.batchSize, async (batch) => {
      let sent = 0;
      let failed = 0;
      for (const row of batch.rows) {
        try {
          await this.publisher.publish(row.payload);
          await batch.markSent(row.id);
          sent += 1;
        } catch (error) {
          failed += 1;
          const attempt = row.attempts + 1;
          const delay = retryDelayMs(
            attempt,
            this.options.retryBaseMs,
            this.options.retryMaxMs,
            this.options.random,
          );
          const message = error instanceof Error ? error.message : String(error);
          await batch.markFailed(row.id, message, new Date(this.options.now().getTime() + delay));
          this.logger.warn(
            { eventId: row.id, type: row.type, attempt, retryInMs: delay, err: message },
            'outbox publish failed',
          );
        }
      }
      return { sent, failed };
    });
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.schedule(0);
  }

  /** Wakes the relay now, e.g. right after a transaction that enqueued events committed. */
  wake(): void {
    if (this.running && this.active === undefined) {
      this.schedule(0);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    await this.active;
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.active = this.tick().finally(() => {
        this.active = undefined;
      });
    }, delayMs);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    let next = this.options.pollIntervalMs;
    try {
      const { sent, failed } = await this.relayOnce();
      if (sent + failed >= this.options.batchSize) {
        next = 0;
      }
      if (Date.now() - this.lastPurge >= this.options.purgeIntervalMs) {
        this.lastPurge = Date.now();
        const purged = await this.store.purgeSent(this.options.retentionSeconds);
        if (purged > 0) {
          this.logger.debug({ purged }, 'outbox purged sent rows');
        }
      }
    } catch (error) {
      this.logger.error({ err: error }, 'outbox relay iteration failed');
    }
    if (this.running) {
      this.schedule(next);
    }
  }
}
