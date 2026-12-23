import type { z } from 'zod';
import { EventEnvelopeSchema, type EventEnvelope } from '../envelope.js';
import { newUuidV7 } from '../ids.js';
import { childTraceparent, newTraceparent } from '../trace.js';
import { aiEvents } from './ai.js';
import { authEvents } from './auth.js';
import type { EventDefinition } from './define.js';
import { notificationsEvents } from './notifications.js';
import { recordsEvents } from './records.js';

export const EVENT_DEFINITIONS = [
  ...authEvents,
  ...recordsEvents,
  ...aiEvents,
  ...notificationsEvents,
] as const;

type AnyDefinition = (typeof EVENT_DEFINITIONS)[number];

export type EventType = AnyDefinition['type'];
export type EventVersion<TType extends EventType> = Extract<
  AnyDefinition,
  { type: TType }
>['version'];
export type EventDefinitionOf<
  TType extends EventType,
  TVersion extends EventVersion<TType> = EventVersion<TType>,
> = Extract<AnyDefinition, { type: TType; version: TVersion }>;
export type EventData<
  TType extends EventType,
  TVersion extends EventVersion<TType> = EventVersion<TType>,
> = z.infer<EventDefinitionOf<TType, TVersion>['data']>;
export type EventDataInput<
  TType extends EventType,
  TVersion extends EventVersion<TType> = EventVersion<TType>,
> = z.input<EventDefinitionOf<TType, TVersion>['data']>;

export type HubEvent = {
  [TType in EventType]: EventEnvelope<TType, EventData<TType>>;
}[EventType];
export type HubEventOf<TType extends EventType> = Extract<HubEvent, { type: TType }>;

const byKey = new Map<string, EventDefinition>();
const latestVersion = new Map<string, number>();
for (const definition of EVENT_DEFINITIONS as readonly EventDefinition[]) {
  const key = `${definition.type}@${definition.version}`;
  if (byKey.has(key)) {
    throw new Error(`Duplicate event definition ${key}`);
  }
  byKey.set(key, definition);
  latestVersion.set(
    definition.type,
    Math.max(latestVersion.get(definition.type) ?? 0, definition.version),
  );
}

export const EVENT_TYPES: readonly EventType[] = [...latestVersion.keys()] as EventType[];

export class UnknownEventError extends Error {
  constructor(type: string, version: number) {
    super(`Unknown event ${type} version ${version}`);
    this.name = 'UnknownEventError';
  }
}

export function isEventType(value: string): value is EventType {
  return latestVersion.has(value);
}

export function getEventDefinition(type: string, version?: number): EventDefinition {
  const resolved = version ?? latestVersion.get(type) ?? 0;
  const definition = byKey.get(`${type}@${resolved}`);
  if (!definition) {
    throw new UnknownEventError(type, resolved);
  }
  return definition;
}

export interface CreateEventOptions {
  source?: string;
  traceparent?: string;
  version?: number;
  occurredAt?: Date;
  id?: string;
}

export function createEvent<TType extends EventType>(
  type: TType,
  data: EventDataInput<TType>,
  options: CreateEventOptions = {},
): HubEventOf<TType> {
  const definition = getEventDefinition(type, options.version);
  if (options.source !== undefined && options.source !== definition.source) {
    throw new Error(
      `Event ${type} must be published by ${definition.source}, not ${options.source}`,
    );
  }
  const envelope = {
    id: options.id ?? newUuidV7(),
    type,
    version: definition.version,
    occurredAt: (options.occurredAt ?? new Date()).toISOString(),
    source: definition.source,
    traceparent: options.traceparent ? childTraceparent(options.traceparent) : newTraceparent(),
    data,
  };
  return definition.envelope.parse(envelope) as HubEventOf<TType>;
}

export function parseEvent(raw: unknown): HubEvent {
  const envelope = EventEnvelopeSchema.parse(raw);
  const definition = getEventDefinition(envelope.type, envelope.version);
  return definition.envelope.parse(raw) as HubEvent;
}

export function parseEnvelope(raw: unknown): EventEnvelope {
  return EventEnvelopeSchema.parse(raw);
}
