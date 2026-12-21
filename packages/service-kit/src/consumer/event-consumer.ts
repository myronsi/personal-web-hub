import {
  parseEnvelope,
  parseEvent,
  type EventType,
  type HubEventOf,
  type HubEvent,
} from '@hub/contracts';
import { runWithRequestContext, resolveTraceparent } from '../context/request-context.js';
import type { Database, Queryable } from '../db/database.js';
import type { Logger } from '../logging/logger.js';
import type { EventBus, SubscriptionOptions } from '../bus/event-bus.js';

export type EventHandler<TType extends EventType> = (
  event: HubEventOf<TType>,
  tx: Queryable,
) => Promise<void>;

interface Registration {
  type: string;
  versions: ReadonlySet<number>;
  handler: (event: HubEvent, tx: Queryable) => Promise<void>;
  options: SubscriptionOptions;
}

export type ConsumeResult = 'handled' | 'duplicate' | 'skipped';

/**
 * Idempotent event consumer. For every delivery, in one transaction of the service DB:
 * insert (consumer, event id) into `processed_events`; if it was already there the event
 * is a duplicate and is dropped; otherwise the handler runs with the same `tx`, so its
 * changes and the dedup row commit (or roll back) together.
 */
export class EventConsumer {
  private readonly registrations = new Map<string, Registration>();

  constructor(
    readonly consumer: string,
    private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Registers a handler. `versions` are the event versions this handler understands;
   * deliveries of other versions (e.g. during a version transition) are skipped.
   */
  on<TType extends EventType>(
    type: TType,
    handler: EventHandler<TType>,
    options: SubscriptionOptions & { versions?: number[] } = {},
  ): this {
    if (this.registrations.has(type)) {
      throw new Error(`A handler for ${type} is already registered`);
    }
    const { versions = [1], ...subscription } = options;
    this.registrations.set(type, {
      type,
      versions: new Set(versions),
      handler: handler as unknown as Registration['handler'],
      options: subscription,
    });
    return this;
  }

  get eventTypes(): string[] {
    return [...this.registrations.keys()];
  }

  /** Subscribes every registered handler on the bus. */
  async attach(bus: EventBus): Promise<void> {
    for (const registration of this.registrations.values()) {
      await bus.subscribe(
        registration.type,
        (envelope) => this.consume(envelope).then(() => undefined),
        registration.options,
      );
    }
  }

  /** Handles one delivery; throws to make the bus retry. */
  async consume(raw: unknown): Promise<ConsumeResult> {
    const envelope = parseEnvelope(raw);
    const registration = this.registrations.get(envelope.type);
    if (!registration || !registration.versions.has(envelope.version)) {
      this.logger.warn(
        { eventId: envelope.id, type: envelope.type, version: envelope.version },
        'event skipped: no handler for this version',
      );
      return 'skipped';
    }
    const event = parseEvent(raw);
    const context = {
      requestId: `event:${event.id}`,
      traceparent: resolveTraceparent(event.traceparent),
    };

    return runWithRequestContext(context, async () => {
      const result = await this.db.transaction(async (tx) => {
        const inserted = await tx.query<{ event_id: string }>(
          `INSERT INTO processed_events (consumer, event_id, event_type) VALUES ($1, $2, $3)
           ON CONFLICT (consumer, event_id) DO NOTHING RETURNING event_id`,
          [this.consumer, event.id, event.type],
        );
        if (inserted.rows.length === 0) {
          return 'duplicate' as const;
        }
        await registration.handler(event, tx);
        return 'handled' as const;
      });
      this.logger.info({ eventId: event.id, type: event.type, result }, 'event consumed');
      return result;
    });
  }
}
