import { isUuidV7, problem } from '@hub/contracts';
import { AUTH_ROUTES, type SessionResponse } from '@hub/contracts/api/auth';
import { RECORDS_ROUTES, type NoteRecord } from '@hub/contracts/api/records';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { testCodeIn } from '../vite.config.js';
import { ApiError, type AuthClient, type RecordsClient } from './clients.js';
import { currentDevice } from './device.js';
import { callHub, DEFAULT_HUB_ORIGIN, hubOrigin } from './http.js';
import { connectToHub } from './hub-clients.js';
import { notesAiClient, titleOf } from './notes-ai-client.js';

const ORIGIN = 'http://hub.test:8080';
const session = (n: number): SessionResponse => ({
  accessToken: `access.token.${String(n)}`,
  tokenType: 'Bearer',
  expiresIn: 600,
  userId: 'user-1',
  deviceId: 'device-1',
  deviceToken: `device-token-${String(n)}`.padEnd(32, 'x'),
});
const NOTE: NoteRecord = {
  id: 'records:note:n1',
  type: 'note',
  revision: 1,
  fields: { title: 'Buy oat milk', body: 'Buy oat milk' },
  createdAt: '2026-12-25T09:00:00.000Z',
  createdBy: 'user',
  updatedAt: '2026-12-25T09:00:00.000Z',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function stubFetch(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetchMock = vi.fn((url: URL, init: RequestInit) => Promise.resolve(answer(url.href, init)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('callHub', () => {
  const call = { route: AUTH_ROUTES.login, schema: z.object({ ok: z.literal(true) }) };

  it('sends JSON with the bearer token to the Hub origin, without cookies', async () => {
    const fetchMock = stubFetch(() => json(200, { ok: true }));

    await callHub(ORIGIN, { ...call, body: { a: 1 }, query: { limit: '5' }, accessToken: 'x.y.z' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url.href).toBe(`${ORIGIN}/v1/auth/login?limit=5`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    expect(init.body).toBe('{"a":1}');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer x.y.z');
  });

  it.each([
    ['a problem body', json(409, problem(409, { detail: 'taken' })), 409, 'taken'],
    [
      'a body it cannot parse',
      new Response('<html>Bad gateway</html>', { status: 502 }),
      502,
      undefined,
    ],
    [
      'a 2xx body that breaks the contract',
      json(200, { ok: 'maybe' }),
      502,
      'The Hub sent an answer the app cannot read',
    ],
  ])('turns %s into ApiError', async (_name, response, status, detail) => {
    stubFetch(() => response);

    const error: unknown = await callHub(ORIGIN, call).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).problem.status).toBe(status);
    expect((error as ApiError).problem.detail).toBe(detail);
  });

  it('leaves a network failure as it is, not as ApiError', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    await expect(callHub(ORIGIN, call)).rejects.toThrow(TypeError);
  });
});

describe('connectToHub', () => {
  const unauthorized = () => json(401, problem(401));

  function connect(refresh: AuthClient['refresh']) {
    const auth: AuthClient = {
      enrol: vi.fn(),
      confirm: vi.fn(),
      login: vi.fn(),
      refresh: vi.fn(refresh),
    };
    const onEnded = vi.fn();
    return { auth, onEnded, connection: connectToHub(ORIGIN, auth, session(1), onEnded) };
  }

  const bearer = (init: RequestInit) => new Headers(init.headers).get('authorization');

  it('refreshes once on 401 and repeats the same request with the new token', async () => {
    const fetchMock = stubFetch((_url, init) =>
      bearer(init) === 'Bearer access.token.2' ? json(201, NOTE) : unauthorized(),
    );
    const { auth, onEnded, connection } = connect(() => Promise.resolve(session(2)));

    const request = {
      id: '01900000-0000-7000-8000-000000000001',
      type: 'note' as const,
      fields: NOTE.fields,
    };
    await expect(connection.records.create(request)).resolves.toEqual(NOTE);

    expect(auth.refresh).toHaveBeenCalledExactlyOnceWith({ deviceToken: session(1).deviceToken });
    expect(fetchMock.mock.calls.map(([, init]) => init.body)).toEqual([
      JSON.stringify(request),
      JSON.stringify(request),
    ]);
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('uses one refresh for requests that fail at the same time', async () => {
    stubFetch((_url, init) =>
      bearer(init) === 'Bearer access.token.2'
        ? json(200, { items: [], nextCursor: null })
        : unauthorized(),
    );
    const { auth, connection } = connect(() => Promise.resolve(session(2)));

    await Promise.all([connection.records.list(), connection.records.list('next')]);

    expect(auth.refresh).toHaveBeenCalledOnce();
  });

  it('ends the session when the refresh answers 401', async () => {
    stubFetch(unauthorized);
    const { onEnded, connection } = connect(() => Promise.reject(new ApiError(problem(401))));

    const error: unknown = await connection.records.list().catch((caught: unknown) => caught);

    expect((error as ApiError).problem.status).toBe(401);
    expect(onEnded).toHaveBeenCalledOnce();
  });

  it('keeps the session through 503, 429 and a lost network, and renews on the next try', async () => {
    stubFetch((_url, init) =>
      bearer(init) === 'Bearer access.token.2'
        ? json(200, { items: [NOTE], nextCursor: null })
        : unauthorized(),
    );
    const failures = [
      new ApiError(problem(503)),
      new ApiError(problem(429)),
      new TypeError('Failed to fetch'),
    ];
    const { auth, onEnded, connection } = connect(() => {
      const failure = failures.shift();
      return failure ? Promise.reject(failure) : Promise.resolve(session(2));
    });

    for (let attempt = 0; attempt < 3; attempt++) {
      const error: unknown = await connection.records.list().catch((caught: unknown) => caught);
      expect((error as ApiError).problem.status).toBe(503);
    }
    await expect(connection.records.list()).resolves.toEqual({ items: [NOTE], nextCursor: null });

    expect(auth.refresh).toHaveBeenCalledTimes(4);
    expect(vi.mocked(auth.refresh).mock.calls.map(([request]) => request.deviceToken)).toEqual(
      Array.from({ length: 4 }, () => session(1).deviceToken),
    );
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('answers a late 401 with the renewed token instead of a second refresh', async () => {
    let answerLate = (_response: Response) => undefined as unknown;
    const late = new Promise<Response>((resolve) => {
      answerLate = resolve;
    });
    let calls = 0;
    const fetchMock = stubFetch((_url, init) => {
      calls += 1;
      if (calls === 2) return late;
      return bearer(init) === 'Bearer access.token.2'
        ? json(200, { items: [], nextCursor: null })
        : unauthorized();
    });
    const { auth, onEnded, connection } = connect(() => Promise.resolve(session(2)));

    const first = connection.records.list();
    const slow = connection.records.list('older');
    await first;
    answerLate(unauthorized());
    await slow;

    expect(auth.refresh).toHaveBeenCalledOnce();
    expect(bearer(fetchMock.mock.calls.at(-1)![1])).toBe('Bearer access.token.2');
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('lists through the records route with the cursor', async () => {
    const fetchMock = stubFetch(() => json(200, { items: [NOTE], nextCursor: null }));

    await connect(vi.fn()).connection.records.list('abc');

    expect(fetchMock.mock.calls[0]![0].href).toBe(
      `${ORIGIN}${RECORDS_ROUTES.list.path}?cursor=abc`,
    );
  });
});

describe('notesAiClient', () => {
  function client(create: RecordsClient['create']) {
    const records: RecordsClient = { create: vi.fn(create), list: vi.fn() };
    return { records, ai: notesAiClient(records) };
  }
  const idsSent = (records: RecordsClient) =>
    vi.mocked(records.create).mock.calls.map(([request]) => request.id);

  it('saves the text unchanged as the body and answers with the note, not with words', async () => {
    const { records, ai } = client(() => Promise.resolve(NOTE));
    const text = 'Plan for Saturday\n- buy oat milk\n- call the dentist';

    await expect(ai.sendMessage({ text })).resolves.toEqual({ reply: '', recordId: NOTE.id });

    const request = vi.mocked(records.create).mock.calls[0]![0];
    expect(request.fields).toEqual({ title: 'Plan for Saturday', body: text });
    expect(isUuidV7(request.id)).toBe(true);
  });

  it('keeps the note id for a retry of the same text and makes a new one otherwise', async () => {
    let tries = 0;
    const { records, ai } = client(() =>
      ++tries === 1 ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(NOTE),
    );

    await expect(ai.sendMessage({ text: 'Buy oat milk' })).rejects.toThrow(TypeError);
    await ai.sendMessage({ text: 'Buy oat milk' });
    await ai.sendMessage({ text: 'Buy oat milk' });

    const [first, retry, next] = idsSent(records);
    expect(retry).toBe(first);
    expect(next).not.toBe(first);
  });

  it('cuts the title to 200 units without splitting a character', () => {
    expect(titleOf('a'.repeat(250))).toHaveLength(200);
    expect(titleOf(`${'a'.repeat(199)}😀 rest`)).toBe('a'.repeat(199));
  });
});

it.each([
  [false, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', { name: 'Browser', platform: 'web' }],
  [
    true,
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    { name: 'Hub app on windows', platform: 'windows' },
  ],
  [
    true,
    'Mozilla/5.0 (Linux; Android 15; Pixel)',
    { name: 'Hub app on android', platform: 'android' },
  ],
  [true, 'Mozilla/5.0 (X11; Linux x86_64)', { name: 'Hub app on linux', platform: 'linux' }],
])('names the device (Tauri: %s, %s)', (inTauri, userAgent, device) => {
  expect(currentDevice(inTauri, userAgent)).toEqual(device);
});

it('allows the Tauri page to connect only to the Hub origin', () => {
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')) as {
    app: { security: { csp: string } };
  };
  const connectSrc = config.app.security.csp.split(';').map((part) => part.trim());

  expect(connectSrc).toContain(`connect-src ${DEFAULT_HUB_ORIGIN}`);
  expect(hubOrigin(undefined)).toBe(DEFAULT_HUB_ORIGIN);
  expect(hubOrigin('https://hub.example.test/some/path')).toBe('https://hub.example.test');
});

it('finds test code among the modules of a bundle', () => {
  expect(testCodeIn(['/app/src/main.tsx', '/app/src/http.ts'])).toBeUndefined();
  expect(testCodeIn(['C:\\app\\src\\app.test.tsx'])).toBe('C:\\app\\src\\app.test.tsx');
  expect(testCodeIn(['/app/src/testing/fakes.ts'])).toBe('/app/src/testing/fakes.ts');
});
