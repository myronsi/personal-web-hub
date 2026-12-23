import { describe, expect, it } from 'vitest';
import {
  createEvent,
  EVENT_DEFINITIONS,
  EVENT_TYPES,
  getEventDefinition,
  isSubject,
  isTraceparent,
  isUuidV7,
  newTraceparent,
  parseEnvelope,
  parseEvent,
  UnknownEventError,
  type HubEvent,
} from '../src/index.js';

describe('event registry', () => {
  it('contains the first-version events, all following the subject rule', () => {
    expect([...EVENT_TYPES].sort()).toEqual(
      [
        'ai.action.executed',
        'ai.digest.ready',
        'ai.memory.updated',
        'auth.device.registered',
        'auth.device.revoked',
        'auth.login.failed',
        'auth.login.succeeded',
        'notifications.notification.delivered',
        'notifications.reminder.fired',
        'records.link.changed',
        'records.record.created',
        'records.record.deleted',
        'records.record.updated',
      ].sort(),
    );
    for (const definition of EVENT_DEFINITIONS) {
      expect(isSubject(definition.type)).toBe(true);
      expect(definition.type.startsWith(`${definition.source}.`)).toBe(true);
    }
  });

  it('throws for unknown events', () => {
    expect(() => getEventDefinition('records.record.created', 99)).toThrow(UnknownEventError);
    expect(() => getEventDefinition('calendar.event.created')).toThrow(UnknownEventError);
  });
});

describe('createEvent', () => {
  it('builds a valid envelope', () => {
    const occurredAt = new Date('2026-01-02T03:04:05.000Z');
    const event = createEvent(
      'records.record.created',
      {
        recordId: 'records:task:12',
        recordType: 'task',
        revision: 1,
        changedFields: ['title', 'dueAt'],
        createdBy: 'ai',
      },
      { occurredAt },
    );
    expect(isUuidV7(event.id)).toBe(true);
    expect(event).toMatchObject({
      type: 'records.record.created',
      version: 1,
      source: 'records',
      occurredAt: '2026-01-02T03:04:05.000Z',
    });
    expect(isTraceparent(event.traceparent)).toBe(true);
    expect(event.data.recordId).toBe('records:task:12');
  });

  it('keeps the trace id of the parent and changes the span', () => {
    const parent = newTraceparent();
    const event = createEvent(
      'auth.login.failed',
      { method: 'totp', reason: 'invalid_code' },
      { traceparent: parent },
    );
    expect(event.traceparent.slice(0, 35)).toBe(parent.slice(0, 35));
    expect(event.traceparent).not.toBe(parent);
  });

  it('rejects fields the schema does not declare (no secret can slip in)', () => {
    expect(() =>
      createEvent('auth.login.succeeded', {
        userId: 'u1',
        method: 'totp',
        // @ts-expect-error -- not part of the contract
        totpSecret: 'synthetic-not-a-secret',
      }),
    ).toThrow();
  });

  it('rejects a wrong source', () => {
    expect(() =>
      createEvent(
        'ai.digest.ready',
        {
          digestId: 'ai:digest:1',
          kind: 'daily',
          periodStart: '2026-01-01T00:00:00Z',
          periodEnd: '2026-01-02T00:00:00Z',
        },
        { source: 'records' },
      ),
    ).toThrow(/must be published by ai/);
  });
});

describe('parseEvent', () => {
  it('round-trips through JSON and narrows by type', () => {
    const original = createEvent('records.link.changed', {
      linkId: '7',
      from: 'records:meeting:3',
      to: 'records:document:4',
      kind: 'relates_to',
      change: 'created',
      createdBy: 'user',
    });
    const parsed: HubEvent = parseEvent(JSON.parse(JSON.stringify(original)));
    if (parsed.type !== 'records.link.changed') {
      throw new Error('narrowing failed');
    }
    expect(parsed.data.kind).toBe('relates_to');
  });

  it('rejects an envelope without traceparent or with a v4 id', () => {
    const event = createEvent('records.record.deleted', {
      recordId: 'records:note:1',
      recordType: 'note',
    });
    const { traceparent: _omit, ...withoutTrace } = event;
    expect(() => parseEvent(withoutTrace)).toThrow();
    expect(() => parseEvent({ ...event, id: '6ba7b810-9dad-41d1-80b4-00c04fd430c8' })).toThrow();
  });

  it('parseEnvelope accepts unknown event types', () => {
    const event = createEvent('records.record.deleted', {
      recordId: 'records:note:1',
      recordType: 'note',
    });
    const unknown = { ...event, type: 'calendar.event.created', data: { anything: true } };
    expect(() => parseEvent(unknown)).toThrow(UnknownEventError);
    expect(parseEnvelope(unknown).type).toBe('calendar.event.created');
  });
});
