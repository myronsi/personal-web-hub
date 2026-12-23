import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  apiPath,
  childTraceparent,
  fieldErrorsFromZod,
  ForwardAuthHeadersSchema,
  FORWARD_AUTH_RESPONSE_HEADERS,
  HEADERS,
  isTraceparent,
  newTraceparent,
  PATHS,
  problem,
  ProblemDetailsSchema,
  PROBLEM_TYPES,
  REQUEST_ID_PATTERN,
  ServiceTokenClaimsSchema,
  toJsonPointer,
} from '../src/index.js';

describe('problem details', () => {
  it('defaults title to the status phrase and type to about:blank', () => {
    expect(problem(404)).toEqual({ type: 'about:blank', title: 'Not Found', status: 404 });
  });

  it('keeps extension members and drops undefined ones', () => {
    const value = problem(400, {
      type: PROBLEM_TYPES.validation,
      detail: 'Invalid body',
      requestId: 'req-1',
      errors: [{ pointer: '/title', detail: 'Required' }],
      retryAfter: undefined,
    });
    expect(value).not.toHaveProperty('retryAfter');
    expect(ProblemDetailsSchema.parse(value)).toEqual(value);
  });

  it('parses a minimal problem with default type', () => {
    expect(ProblemDetailsSchema.parse({ title: 'Conflict', status: 409, extra: 1 })).toEqual({
      type: 'about:blank',
      title: 'Conflict',
      status: 409,
      extra: 1,
    });
  });

  it('builds JSON pointers from zod errors', () => {
    expect(toJsonPointer(['a/b', 0, 'c~d'])).toBe('/a~1b/0/c~0d');
    const result = z
      .object({ title: z.string(), tags: z.array(z.string()) })
      .safeParse({ tags: [1] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        fieldErrorsFromZod(result.error)
          .map((e) => e.pointer)
          .sort(),
      ).toEqual(['/tags/0', '/title']);
    }
  });
});

describe('headers and paths', () => {
  it('lists ForwardAuth response headers matching HEADERS', () => {
    expect(FORWARD_AUTH_RESPONSE_HEADERS.map((h) => h.toLowerCase())).toEqual([
      HEADERS.userId,
      HEADERS.deviceId,
      HEADERS.identity,
    ]);
  });

  it('validates ForwardAuth headers', () => {
    expect(
      ForwardAuthHeadersSchema.safeParse({ 'x-hub-user-id': 'user-1', 'x-hub-identity': 'a.b.c' })
        .success,
    ).toBe(true);
    expect(ForwardAuthHeadersSchema.safeParse({ 'x-hub-user-id': 'user-1' }).success).toBe(false);
  });

  it('validates request ids', () => {
    expect(REQUEST_ID_PATTERN.test('0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')).toBe(true);
    expect(REQUEST_ID_PATTERN.test('bad id\n')).toBe(false);
    expect(REQUEST_ID_PATTERN.test('x'.repeat(129))).toBe(false);
  });

  it('versions paths', () => {
    expect(apiPath('/records/{id}')).toBe('/v1/records/{id}');
    expect(PATHS.forwardAuthVerify).toBe('/v1/auth/verify');
  });
});

describe('traceparent', () => {
  it('generates and derives valid values', () => {
    const parent = newTraceparent();
    expect(isTraceparent(parent)).toBe(true);
    expect(isTraceparent(childTraceparent(parent))).toBe(true);
    expect(isTraceparent('00-00000000000000000000000000000000-00f067aa0ba902b7-01')).toBe(false);
    expect(isTraceparent(childTraceparent('garbage'))).toBe(true);
  });
});

describe('service token claims', () => {
  it('validates scopes', () => {
    const base = {
      iss: 'ai',
      sub: 'ai',
      aud: 'records',
      kind: 'service',
      iat: 1,
      exp: 61,
      jti: 'j1',
    };
    expect(
      ServiceTokenClaimsSchema.safeParse({
        ...base,
        scope: 'records:write records:tool.create_record',
      }).success,
    ).toBe(true);
    expect(ServiceTokenClaimsSchema.safeParse({ ...base, scope: 'Records:Write' }).success).toBe(
      false,
    );
  });
});
