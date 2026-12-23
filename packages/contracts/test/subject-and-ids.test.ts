import { describe, expect, it } from 'vitest';
import {
  formatGlobalId,
  formatSubject,
  GlobalIdSchema,
  InvalidGlobalIdError,
  InvalidSubjectError,
  isGlobalId,
  isSubject,
  isUuidV7,
  newUuidV7,
  parseGlobalId,
  parseSubject,
  safeParseGlobalId,
  subjectMatches,
} from '../src/index.js';

describe('subject', () => {
  it('accepts <service>.<entity>.<action>', () => {
    expect(isSubject('records.record.created')).toBe(true);
    expect(isSubject('auth.login.failed')).toBe(true);
    expect(isSubject('ai.digest.ready')).toBe(true);
  });

  it.each([
    'notification.delivered',
    'Records.record.created',
    'a.b.c.d',
    'records..created',
    'records.record.created ',
  ])('rejects %j', (value) => {
    expect(isSubject(value)).toBe(false);
    expect(() => parseSubject(value)).toThrow(InvalidSubjectError);
  });

  it('parses and formats', () => {
    expect(parseSubject('records.link.changed')).toEqual({
      service: 'records',
      entity: 'link',
      action: 'changed',
    });
    expect(formatSubject({ service: 'ai', entity: 'memory', action: 'updated' })).toBe(
      'ai.memory.updated',
    );
  });

  it('matches filters with * per segment', () => {
    expect(subjectMatches('records.record.*', 'records.record.deleted')).toBe(true);
    expect(subjectMatches('*.*.deleted', 'records.record.deleted')).toBe(true);
    expect(subjectMatches('records.record.*', 'records.link.changed')).toBe(false);
    expect(subjectMatches('records.*', 'records.record.created')).toBe(false);
  });
});

describe('global id', () => {
  it('parses service:type:id', () => {
    expect(parseGlobalId('records:goal:45')).toEqual({
      service: 'records',
      type: 'goal',
      id: '45',
    });
    expect(parseGlobalId('ai:message:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b').id).toBe(
      '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
    );
  });

  it.each([
    'records:goal',
    'records:goal:',
    'Records:goal:1',
    'records:goal:1:2',
    'records:goal:a b',
    ':goal:1',
  ])('rejects %j', (value) => {
    expect(isGlobalId(value)).toBe(false);
    expect(safeParseGlobalId(value)).toBeUndefined();
    expect(() => parseGlobalId(value)).toThrow(InvalidGlobalIdError);
    expect(GlobalIdSchema.safeParse(value).success).toBe(false);
  });

  it('formats and round-trips', () => {
    const id = formatGlobalId({ service: 'storage', type: 'file', id: '9' });
    expect(id).toBe('storage:file:9');
    expect(GlobalIdSchema.parse(id)).toBe(id);
    expect(() => formatGlobalId({ service: 'storage', type: 'file', id: '' })).toThrow(
      InvalidGlobalIdError,
    );
  });
});

describe('uuid v7', () => {
  it('generates time-ordered v7 ids', () => {
    const first = newUuidV7();
    const second = newUuidV7();
    expect(isUuidV7(first)).toBe(true);
    expect(first < second).toBe(true);
    expect(isUuidV7('6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe(false);
  });
});
