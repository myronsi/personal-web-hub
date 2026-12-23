import { describe, expect, it } from 'vitest';
import {
  allEventSubscriptions,
  createEvent,
  DataClassSchema,
  EVENT_SUBSCRIPTIONS,
  eventTypesMatching,
  HEADERS,
  healthHttpStatus,
  HealthReportSchema,
  IDEMPOTENCY_KEY_PATTERN,
  KNOWN_SCOPES,
  LoginMethodSchema,
  parseEvent,
  SCOPE_PATTERN,
  SCOPES,
  subscribedEventTypes,
  V1_SERVICES,
} from '../src/index.js';

describe('event source', () => {
  it('refuses an envelope whose source is not the service named by its type', () => {
    const event = createEvent('auth.device.registered', {
      userId: 'user-1',
      deviceId: 'device-1',
      platform: 'android',
    });
    expect(() => parseEvent({ ...event, source: 'ai' })).toThrow();
    expect(parseEvent(event).source).toBe('auth');
  });
});

describe('auth additions', () => {
  it('knows sign-in by pairing code and device revocation', () => {
    expect(LoginMethodSchema.parse('pairing_code')).toBe('pairing_code');
    const revoked = createEvent('auth.device.revoked', {
      userId: 'user-1',
      deviceId: 'device-1',
      reason: 'user',
    });
    expect(parseEvent(revoked).type).toBe('auth.device.revoked');
  });
});

describe('data classes, headers and scopes', () => {
  it('lists the four data classes', () => {
    expect(DataClassSchema.options).toEqual(['ordinary', 'personal', 'finance', 'health']);
    expect(DataClassSchema.safeParse('secret').success).toBe(false);
  });

  it('names the idempotency key header and its format', () => {
    expect(HEADERS.idempotencyKey).toBe('idempotency-key');
    expect(IDEMPOTENCY_KEY_PATTERN.test('0193f2a4-7c1e-7000-8000-000000000001')).toBe(true);
    expect(IDEMPOTENCY_KEY_PATTERN.test('short')).toBe(false);
  });

  it('keeps every known scope in the <service>:<permission> form of its group', () => {
    for (const scope of KNOWN_SCOPES) {
      expect(scope).toMatch(SCOPE_PATTERN);
    }
    for (const [service, group] of Object.entries(SCOPES)) {
      for (const scope of Object.values(group)) {
        expect(scope.startsWith(`${service}:`)).toBe(true);
      }
    }
  });
});

describe('health report', () => {
  it('accepts a degraded report with outbox and queue signals', () => {
    const report = HealthReportSchema.parse({
      status: 'degraded',
      service: 'records',
      version: '0.1.0',
      checkedAt: '2026-12-23T10:00:00.000Z',
      checks: { database: 'ok', outbox: 'degraded', queue: 'ok' },
      outbox: { pending: 12, oldestPendingAgeSeconds: 900 },
      queue: { queued: 0, oldestQueuedAgeSeconds: null },
    });
    expect(healthHttpStatus(report.status)).toBe(200);
    expect(healthHttpStatus('fail')).toBe(503);
  });

  it('refuses an unknown status', () => {
    expect(
      HealthReportSchema.safeParse({
        status: 'warning',
        service: 'records',
        version: '0.1.0',
        checkedAt: '2026-12-23T10:00:00.000Z',
        checks: {},
      }).success,
    ).toBe(false);
  });
});

describe('subscription map', () => {
  it('names only first-version services and filters that match known events', () => {
    expect(Object.keys(EVENT_SUBSCRIPTIONS).sort()).toEqual([...V1_SERVICES].sort());
    for (const filters of Object.values(EVENT_SUBSCRIPTIONS)) {
      for (const filter of filters) {
        expect(eventTypesMatching(filter).length).toBeGreaterThan(0);
      }
    }
  });

  it('expands wildcards and leaves out the consumer’s own events', () => {
    expect(subscribedEventTypes('ai')).toEqual([
      'records.record.created',
      'records.record.updated',
      'records.record.deleted',
    ]);
    expect(subscribedEventTypes('records')).toEqual(['ai.memory.updated']);
    expect(subscribedEventTypes('notifications')).toContain('auth.device.revoked');
    expect(subscribedEventTypes('auth')).toEqual([]);
    expect(subscribedEventTypes('unknown')).toEqual([]);
  });

  it('lists every consumer and event type pair once', () => {
    const pairs = allEventSubscriptions().map(({ consumer, type }) => `${consumer}/${type}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect(pairs).toContain('notifications/records.record.created');
  });

  it('refuses an invalid filter', () => {
    expect(() => eventTypesMatching('records.*')).toThrow(/Invalid subject filter/);
  });
});
