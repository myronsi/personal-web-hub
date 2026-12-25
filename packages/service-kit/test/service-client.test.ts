import { describe, expect, it } from 'vitest';
import { ServiceCallError, ServiceClient, TokenIssuer } from '../src/index.js';
import { createTestKeys } from '../src/testing/index.js';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

async function setup(responses: (() => Response | Promise<Response>)[]) {
  const { pairs } = await createTestKeys(['ai']);
  const issuer = await TokenIssuer.create('ai', pairs.ai!.privateJwk);
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const fetchStub: typeof fetch = (input, init) => {
    calls.push({
      url: input instanceof URL ? input.href : typeof input === 'string' ? input : input.url,
      method: init?.method ?? 'GET',
      headers: init?.headers as Record<string, string>,
      body: init?.body,
    });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return Promise.resolve(next!());
  };
  const client = new ServiceClient({
    target: 'records',
    baseUrl: 'http://records:3000',
    issuer,
    fetch: fetchStub,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
  });
  return { client, calls, sleeps };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const networkDown = () => Promise.reject(new TypeError('fetch failed'));

describe('ServiceClient', () => {
  it('never sends the service token to another host', async () => {
    const { client, calls } = await setup([() => json(200, {})]);
    for (const path of ['//attacker.test/v1/x', '/\\attacker.test/v1/x']) {
      await expect(client.get(path as `/${string}`)).rejects.toThrow(
        'Service path must be a path on records',
      );
    }
    expect(calls).toHaveLength(0);
    await client.get('/v1/records/1?view=full');
    expect(calls[0]?.url).toBe('http://records:3000/v1/records/1?view=full');
  });

  it('retries idempotent requests on 503 and network errors with growing backoff', async () => {
    const { client, calls, sleeps } = await setup([
      () => json(503, {}),
      networkDown,
      () => json(200, { ok: true }),
    ]);
    await expect(client.get('/v1/records/1')).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([100, 200]);
    expect(calls[0]?.headers.authorization).not.toBe(calls[2]?.headers.authorization);
  });

  it('gives up after the retries and reports the last status', async () => {
    const { client, calls } = await setup([() => json(502, {})]);
    const error: unknown = await client.delete('/v1/records/1').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceCallError);
    expect((error as ServiceCallError).status).toBe(502);
    expect(calls).toHaveLength(3);
  });

  it('does not retry a POST that is not marked idempotent, nor a 4xx or 500', async () => {
    const post = await setup([() => json(503, {})]);
    await expect(post.client.post('/v1/records', { title: 'x' })).rejects.toBeInstanceOf(
      ServiceCallError,
    );
    expect(post.calls).toHaveLength(1);
    const dropped = await setup([networkDown, () => json(201, {})]);
    await expect(dropped.client.post('/v1/records', { title: 'x' })).rejects.toThrow(
      'fetch failed',
    );
    expect(dropped.calls).toHaveLength(1);
    for (const status of [400, 409, 500]) {
      const get = await setup([() => json(status, {})]);
      await expect(get.client.get('/v1/records/1')).rejects.toBeInstanceOf(ServiceCallError);
      expect(get.calls).toHaveLength(1);
    }
  });

  it('retries a POST marked idempotent with the same body', async () => {
    const { client, calls } = await setup([networkDown, () => json(200, { id: 'r1' })]);
    await expect(client.post('/v1/records', { id: 'r1' }, { idempotent: true })).resolves.toEqual({
      id: 'r1',
    });
    expect(calls.map((call) => call.body)).toEqual(['{"id":"r1"}', '{"id":"r1"}']);
    expect(Object.keys(calls[0]!.headers)).not.toContain('idempotency-key');
  });
});
