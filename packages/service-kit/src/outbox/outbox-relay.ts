import type { EventEnvelope } from '@hub/contracts';
import { connectionFailureCode, isServerError, redactedMessage } from '../db/errors.js';
import type { Logger } from '../logging/logger.js';
import type { OutboxStore } from './outbox-store.js';

export interface EventPublisher {
  publish(event: EventEnvelope): Promise<void>;
}

export interface OutboxRelayOptions {
  batchSize?: number;
  pollIntervalMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  retentionSeconds?: number;
  purgeIntervalMs?: number;
  now?: () => Date;
  random?: () => number;
}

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

export class OutboxRelay {
  private readonly options: Required<OutboxRelayOptions>;
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private active: Promise<void> | undefined;
  private lastPurge = 0;
  private publishFailureLogged = false;
  private pollFailureLogged = false;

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

  async relayOnce(): Promise<{ sent: number; failed: number }> {
    return this.store.withPendingBatch(this.options.batchSize, async (batch) => {
      let sent = 0;
      let failed = 0;
      for (const row of batch.rows) {
        try {
          await this.publisher.publish(row.payload);
          await batch.markSent(row.id);
          sent += 1;
          this.publishFailureLogged = false;
        } catch (error) {
          failed += 1;
          const attempt = row.attempts + 1;
          const delay = retryDelayMs(
            attempt,
            this.options.retryBaseMs,
            this.options.retryMaxMs,
            this.options.random,
          );
          const raw = error instanceof Error ? error.message : String(error);
          const message = isServerError(error) ? (redactedMessage(error) ?? raw) : raw;
          await batch.markFailed(row.id, message, new Date(this.options.now().getTime() + delay));
          const unavailable = connectionFailureCode(error) !== undefined;
          const level = unavailable || this.publishFailureLogged ? 'debug' : 'warn';
          this.publishFailureLogged ||= !unavailable;
          this.logger[level](
            { eventId: row.id, type: row.type, attempt, retryInMs: delay, err: error },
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
      this.pollFailureLogged = false;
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
      const unavailable = connectionFailureCode(error) !== undefined;
      const level = unavailable || this.pollFailureLogged ? 'debug' : 'error';
      this.pollFailureLogged ||= !unavailable;
      this.logger[level]({ err: error }, 'outbox relay iteration failed');
    }
    if (this.running) {
      this.schedule(next);
    }
  }
}
