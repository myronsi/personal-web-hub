import { EVENT_TYPES, getEventDefinition, type EventType } from './events/registry.js';
import type { V1ServiceName } from './services.js';
import { SUBJECT_FILTER_PATTERN, subjectMatches } from './subject.js';

export type EventSubscriptionMap = Readonly<Record<string, readonly string[]>>;

export const EVENT_SUBSCRIPTIONS = {
  auth: [],
  records: ['*.*.deleted', 'ai.memory.updated'],
  ai: ['records.record.*'],
  notifications: [
    'records.record.*',
    'records.link.changed',
    'ai.digest.ready',
    'ai.action.executed',
    'ai.memory.updated',
    'auth.login.failed',
    'auth.device.registered',
    'auth.device.revoked',
  ],
} as const satisfies Readonly<Record<V1ServiceName, readonly string[]>>;

export function eventTypesMatching(filter: string): EventType[] {
  if (!SUBJECT_FILTER_PATTERN.test(filter)) {
    throw new Error(`Invalid subject filter: ${filter}`);
  }
  return EVENT_TYPES.filter((type) => subjectMatches(filter, type));
}

export function subscribedEventTypes(
  consumer: string,
  map: EventSubscriptionMap = EVENT_SUBSCRIPTIONS,
): EventType[] {
  const filters = map[consumer] ?? [];
  const types = new Set(filters.flatMap(eventTypesMatching));
  return EVENT_TYPES.filter(
    (type) => types.has(type) && getEventDefinition(type).source !== consumer,
  );
}

export interface EventSubscription {
  consumer: string;
  type: EventType;
}

export function allEventSubscriptions(
  map: EventSubscriptionMap = EVENT_SUBSCRIPTIONS,
): EventSubscription[] {
  return Object.keys(map).flatMap((consumer) =>
    subscribedEventTypes(consumer, map).map((type) => ({ consumer, type })),
  );
}
