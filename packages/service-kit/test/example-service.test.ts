import { fileURLToPath } from 'node:url';
import { createEvent, HealthReportSchema, type EventEnvelope } from '@hub/contracts';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { importJWK, SignJWT } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../example/src/app.module.js';
import { buildOpenApi } from '../example/src/openapi.js';
import {
  configureApp,
  JSON_BODY_LIMIT_BYTES,
  DATABASE,
  EVENT_BUS,
  EventConsumer,
  loadMigrations,
  runMigrations,
  serviceKitMigrations,
  type ServiceConfig,
} from '../src/index.js';
import {
  createTestConfig,
  createTestKeys,
  forwardAuthHeaders,
  InMemoryBus,
  RecordingDatabase,
  serviceAuthHeaders,
} from '../src/testing/index.js';
import { PgliteDatabase } from '../src/testing/pglite.js';
import {
  forwardThroughChain,
  loadTraefikMiddlewares,
  type TraefikMiddlewares,
} from './support/traefik-gateway.js';

const migrationsDir = fileURLToPath(new URL('../example/migrations', import.meta.url));

async function createApp(config: ServiceConfig, db: unknown): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register({ config, background: false })],
  })
    .overrideProvider(DATABASE)
    .useValue(db)
    .overrideProvider(EVENT_BUS)
    .useValue(new InMemoryBus())
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.init();
  return app;
}

describe('example service over HTTP', () => {
  let app: INestApplication;
  let db: PgliteDatabase;
  let pairs: Awaited<ReturnType<typeof createTestConfig>>['pairs'];
  let user: Record<string, string>;

  beforeAll(async () => {
    const test = await createTestConfig('records');
    pairs = test.pairs;
    db = await PgliteDatabase.create('records');
    await runMigrations({
      db,
      migrations: [...serviceKitMigrations, ...(await loadMigrations(migrationsDir))],
    });
    app = await createApp(test.config, db);
    user = await forwardAuthHeaders(pairs.auth!, { userId: 'user-1', deviceId: 'device-1' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves /healthz without authentication', async () => {
    const response = await request(app.getHttpServer()).get('/healthz').expect(200);
    expect(HealthReportSchema.parse(response.body)).toMatchObject({
      status: 'ok',
      service: 'records',
      version: '0.0.0-test',
      checks: { database: 'ok', outbox: 'ok', queue: 'ok' },
      outbox: { pending: 0, oldestPendingAgeSeconds: null },
      queue: { queued: 0, oldestQueuedAgeSeconds: null },
    });
    expect(response.headers['x-request-id']).toBeTruthy();
  });

  it('answers 401 problem+json without ForwardAuth headers', async () => {
    const response = await request(app.getHttpServer())
      .post('/v1/records')
      .send({ type: 'note', title: 'x' })
      .expect(401);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body).toMatchObject({
      status: 401,
      type: 'urn:hub:problem:unauthenticated',
      instance: '/v1/records',
    });
    expect(response.body.requestId).toBe(response.headers['x-request-id']);
  });

  it('parses JSON bodies up to 256 KiB and answers 413 above', async () => {
    const bodyOfBytes = (bytes: number) => {
      const frame = '{"type":"note","title":""}';
      return `{"type":"note","title":"${'x'.repeat(bytes - frame.length)}"}`;
    };
    const send = (body: string) =>
      request(app.getHttpServer())
        .post('/v1/records')
        .set({ ...user, 'content-type': 'application/json', 'x-request-id': 'req-413' })
        .send(body);
    expect((await send(bodyOfBytes(JSON_BODY_LIMIT_BYTES))).status).toBe(400);
    const tooLarge = await send(bodyOfBytes(JSON_BODY_LIMIT_BYTES + 1));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(tooLarge.body.requestId).toBe('req-413');
    expect(tooLarge.headers['x-request-id']).toBe('req-413');
  });

  it('rejects user headers without a valid assertion, or that do not match it', async () => {
    const server = app.getHttpServer();
    await request(server)
      .post('/v1/records')
      .set({ 'x-hub-user-id': 'user-1' })
      .send({ type: 'note', title: 'x' })
      .expect(401);
    const { pairs: strangers } = await createTestKeys(['auth']);
    const forged = await forwardAuthHeaders(strangers.auth!, { userId: 'user-1' });
    await request(server)
      .post('/v1/records')
      .set(forged)
      .send({ type: 'note', title: 'x' })
      .expect(401);
    await request(server)
      .post('/v1/records')
      .set({ ...user, 'x-hub-user-id': 'user-2' })
      .send({ type: 'note', title: 'x' })
      .expect(401);
    await request(server)
      .post('/v1/records')
      .set({ ...user, 'x-hub-device-id': 'device-2' })
      .send({ type: 'note', title: 'x' })
      .expect(401);
  });

  it('creates a record and its event in one transaction, keeping the request id and trace', async () => {
    const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const response = await request(app.getHttpServer())
      .post('/v1/records')
      .set({ ...user, 'x-request-id': 'req-from-client', traceparent })
      .send({ type: 'note', title: 'Buy milk' })
      .expect(201);
    expect(response.headers['x-request-id']).toBe('req-from-client');
    expect(response.body).toMatchObject({ type: 'note', title: 'Buy milk' });
    expect(response.body.id).toMatch(/^records:note:[0-9a-f-]{36}$/);

    const { rows } = await db.query<{ payload: EventEnvelope }>('SELECT payload FROM outbox');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({
      type: 'records.record.created',
      source: 'records',
      data: { recordId: response.body.id },
    });
    expect(rows[0]?.payload.traceparent.slice(0, 35)).toBe(traceparent.slice(0, 35));
  });

  it('validates the body with zod and lists the invalid fields', async () => {
    const response = await request(app.getHttpServer())
      .post('/v1/records')
      .set(user)
      .send({ type: 'poem', extra: 1 })
      .expect(400);
    expect(response.body.type).toBe('urn:hub:problem:validation-error');
    expect(response.body.errors.map((e: { pointer: string }) => e.pointer).sort()).toEqual([
      '',
      '/title',
      '/type',
    ]);
  });

  it('lets services with the right scope read, and refuses those without it', async () => {
    const server = app.getHttpServer();
    const created = await request(server)
      .post('/v1/records')
      .set(user)
      .send({ type: 'task', title: 'Call' })
      .expect(201);
    const id = (created.body.id as string).split(':')[2]!;

    await request(server).get(`/v1/records/${id}`).set(user).expect(200);
    const withScope = await serviceAuthHeaders(pairs.ai!, 'ai', 'records', ['records:read']);
    await request(server).get(`/v1/records/${id}`).set(withScope).expect(200);
    const withoutScope = await serviceAuthHeaders(pairs.ai!, 'ai', 'records');
    await request(server).get(`/v1/records/${id}`).set(withoutScope).expect(403);
    const wrongAudience = await serviceAuthHeaders(pairs.ai!, 'ai', 'notifications', [
      'records:read',
    ]);
    await request(server).get(`/v1/records/${id}`).set(wrongAudience).expect(401);
    await request(server)
      .post('/v1/records')
      .set(withScope)
      .send({ type: 'note', title: 'x' })
      .expect(403);
  });

  it('answers 404 as problem+json for missing records and unknown routes', async () => {
    const server = app.getHttpServer();
    const missing = await request(server)
      .get('/v1/records/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')
      .set(user)
      .expect(404);
    expect(missing.body).toMatchObject({ type: 'urn:hub:problem:not-found', status: 404 });
    const unknown = await request(server).get('/v1/nothing-here').set(user).expect(404);
    expect(unknown.headers['content-type']).toMatch(/^application\/problem\+json/);
  });

  describe('behind the real Traefik chain', () => {
    const middlewares = loadTraefikMiddlewares();
    let clientAccessToken: string;

    beforeAll(async () => {
      const authKey = await importJWK(pairs.auth!.privateJwk, 'EdDSA');
      clientAccessToken = await new SignJWT({ did: 'device-1' })
        .setProtectedHeader({ alg: 'EdDSA' })
        .setIssuer('auth')
        .setAudience('hub-access')
        .setSubject('user-1')
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(authKey);
    });

    async function throughGateway(
      chainMiddlewares: TraefikMiddlewares,
    ): Promise<Record<string, string>> {
      const forwarded = await forwardThroughChain(
        chainMiddlewares,
        'hub-secure',
        {
          authorization: `Bearer ${clientAccessToken}`,
          cookie: 'hub_refresh=synthetic',
          'x-request-id': 'gateway-req-1',
        },
        async (toAuth) =>
          toAuth.Authorization === `Bearer ${clientAccessToken}`
            ? forwardAuthHeaders(pairs.auth!, { userId: 'user-1', deviceId: 'device-1' })
            : undefined,
      );
      if (!forwarded) {
        throw new Error('auth refused the synthetic client token');
      }
      return forwarded;
    }

    it('accepts what Traefik forwards for a client that sent its access token', async () => {
      const forwarded = await throughGateway(middlewares);
      expect(forwarded).not.toHaveProperty('authorization');
      expect(forwarded).not.toHaveProperty('cookie');
      await request(app.getHttpServer())
        .post('/v1/records')
        .set(forwarded)
        .send({ type: 'note', title: 'via gateway' })
        .expect(201);
    });

    it('refuses the same request when the chain lets the client token through', async () => {
      const withoutStripping = structuredClone(middlewares);
      withoutStripping['hub-secure']!.chain!.middlewares = withoutStripping[
        'hub-secure'
      ]!.chain!.middlewares.filter((name) => name !== 'hub-strip-credentials');
      const forwarded = await throughGateway(withoutStripping);
      expect(forwarded.authorization).toBe(`Bearer ${clientAccessToken}`);
      const response = await request(app.getHttpServer())
        .post('/v1/records')
        .set(forwarded)
        .send({ type: 'note', title: 'via leaky gateway' })
        .expect(401);
      expect(response.body.detail).toBe('Send either a service token or gateway identity');
    });

    it('refuses a service token sent together with gateway identity headers', async () => {
      const service = await serviceAuthHeaders(pairs.ai!, 'ai', 'records', ['records:read']);
      await request(app.getHttpServer())
        .get('/v1/records/0193f2a4-7c1e-7000-8000-000000000001')
        .set({ ...service, ...user })
        .expect(401);
    });
  });

  it('registers the event handler, which runs idempotently against the schema', async () => {
    const consumer = app.get(EventConsumer);
    expect(consumer.eventTypes).toEqual(['ai.memory.updated']);
    await db.query(
      "INSERT INTO entity_links (source, target, kind) VALUES ('records:note:1', 'ai:fact:5', 'relates_to')",
    );
    const event = createEvent('ai.memory.updated', { factId: 'ai:fact:5', change: 'deleted' });
    expect(await consumer.consume(event)).toBe('handled');
    expect(await consumer.consume(event)).toBe('duplicate');
    const { rows } = await db.query<{ broken: boolean }>(
      "SELECT broken FROM entity_links WHERE target = 'ai:fact:5'",
    );
    expect(rows[0]?.broken).toBe(true);
  });
});

describe('example service health', () => {
  it('answers 503 without details when the database is down', async () => {
    const { config } = await createTestConfig('records');
    const broken = new RecordingDatabase('records', () => {
      throw new Error('connection refused to 10.0.0.1');
    });
    const app = await createApp(config, broken);
    const response = await request(app.getHttpServer()).get('/healthz').expect(503);
    expect(response.body).toMatchObject({
      status: 'fail',
      checks: { database: 'fail', outbox: 'fail', queue: 'ok' },
    });
    expect(JSON.stringify(response.body)).not.toContain('10.0.0.1');
    await app.close();
    expect(broken.closed).toBe(true);
  });
});

describe('example OpenAPI', () => {
  it('documents versioned routes with problem responses', () => {
    const document = buildOpenApi();
    expect(Object.keys(document.paths ?? {})).toEqual(['/v1/records', '/v1/records/{id}']);
    expect(document.components?.schemas).toHaveProperty('CreateRecord');
    expect(document.components?.schemas).toHaveProperty('ProblemDetails');
  });
});
