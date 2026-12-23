import {
  EVENT_SUBSCRIPTIONS,
  eventTypesMatching,
  parseEnvelope,
  parseEvent,
  subscribedEventTypes,
  type EventSubscriptionMap,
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

export type ConsumerOptions = SubscriptionOptions & { versions?: number[] };

export class EventConsumer {
  private readonly registrations = new Map<string, Registration>();
  private readonly subscribedTypes: readonly EventType[];

  constructor(
    readonly consumer: string,
    private readonly db: Database,
    private readonly logger: Logger,
    subscriptions: EventSubscriptionMap = EVENT_SUBSCRIPTIONS,
  ) {
    this.subscribedTypes = subscribedEventTypes(consumer, subscriptions);
  }

  on<TType extends EventType>(
    type: TType,
    handler: EventHandler<TType>,
    options: ConsumerOptions = {},
  ): this {
    this.register(type, handler as unknown as Registration['handler'], options);
    return this;
  }

  onMatching(
    filter: string,
    handler: (event: HubEvent, tx: Queryable) => Promise<void>,
    options: ConsumerOptions = {},
  ): this {
    const types = eventTypesMatching(filter).filter((type) => this.subscribedTypes.includes(type));
    if (types.length === 0) {
      throw new Error(`${this.consumer} is subscribed to no event matching ${filter}`);
    }
    for (const type of types) {
      this.register(type, handler, options);
    }
    return this;
  }

  private register(type: EventType, handler: Registration['handler'], options: ConsumerOptions) {
    if (!this.subscribedTypes.includes(type)) {
      throw new Error(`${this.consumer} is not subscribed to ${type} in EVENT_SUBSCRIPTIONS`);
    }
    if (this.registrations.has(type)) {
      throw new Error(`A handler for ${type} is already registered`);
    }
    const { versions = [1], ...subscription } = options;
    this.registrations.set(type, {
      type,
      versions: new Set(versions),
      handler,
      options: subscription,
    });
  }

  get eventTypes(): string[] {
    return [...this.registrations.keys()];
  }

  get unhandledEventTypes(): EventType[] {
    return this.subscribedTypes.filter((type) => !this.registrations.has(type));
  }

  async attach(bus: EventBus): Promise<void> {
    if (this.unhandledEventTypes.length > 0) {
      this.logger.warn(
        { eventTypes: this.unhandledEventTypes },
        'subscribed event types without a handler: their queue keeps growing',
      );
    }
    for (const registration of this.registrations.values()) {
      await bus.subscribe(
        registration.type,
        (envelope) => this.consume(envelope).then(() => undefined),
        registration.options,
      );
    }
  }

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
