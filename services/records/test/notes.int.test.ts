import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { IDENTITY_ASSERTION_AUDIENCE, SCOPES, TOKEN_ALGORITHM } from '@hub/contracts';
import {
  NoteRecordPageSchema as RecordPage,
  NoteRecordSchema as NoteRecord,
  NoteVersionPageSchema as VersionPage,
} from '@hub/contracts/api/records';
import { configureApp, DATABASE, EVENT_BUS, migrate, TokenIssuer } from '@hub/service-kit';
import type { Database, ServiceConfig } from '@hub/service-kit';
import { createTestConfig, forwardAuthHeaders, InMemoryBus } from '@hub/service-kit/testing';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { importJWK, SignJWT } from 'jose';
import request from 'supertest';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { NotesStore } from '../src/notes.store.js';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const PASSWORDS = {
  POSTGRES_PASSWORD: 'admin-test-only',
  HUB_BUS_DB_PASSWORD: 'bus-test-only',
  RECORDS_DB_PASSWORD: 'records-test-only',
};
type Headers = Record<string, string>;

describe.skipIf(!inject('dockerAvailable'))('records notes on real Postgres', () => {
  let container: StartedTestContainer;
  let config: ServiceConfig;
  let pairs: Awaited<ReturnType<typeof createTestConfig>>['pairs'];
  let app: INestApplication;

  async function startApp(): Promise<INestApplication> {
    const url = new URL(`postgres://${container.getHost()}/hub`);
    url.port = String(container.getMappedPort(5432));
    url.username = 'svc_records';
    url.password = PASSWORDS.RECORDS_DB_PASSWORD;
    config = { ...config, database: { url: url.href, schema: 'records' } };
    await migrate(config, path('../migrations'));
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register({ config, background: false })],
    })
      .overrideProvider(EVENT_BUS)
      .useValue(new InMemoryBus())
      .compile();
    const started = moduleRef.createNestApplication({ logger: false });
    configureApp(started);
    return started.init();
  }

  const as = (userId: string) => forwardAuthHeaders(pairs.auth!, { userId, deviceId: 'device-1' });

  async function api(
    method: 'get' | 'post' | 'patch',
    url: string,
    who: string | Headers,
    body?: object,
  ) {
    const call = request(app.getHttpServer())[method](url);
    call.set(typeof who === 'string' ? await as(who) : who);
    return body === undefined ? call : call.send(body);
  }

  async function serviceToken(caller: string, scopes: string[], actingUserId?: string) {
    const issuer = await TokenIssuer.create(caller, pairs[caller]!.privateJwk);
    const token = await issuer.issueServiceToken({ audience: 'records', scopes, actingUserId });
    return { authorization: `Bearer ${token}` };
  }

  async function createNote(userId: string, title: string, body = `${title} body`) {
    const response = await api('post', '/v1/records', userId, {
      type: 'note',
      fields: { title, body },
    });
    expect(response.status).toBe(201);
    return NoteRecord.parse(response.body);
  }

  const outbox = async (recordId: string) =>
    (
      await app
        .get<Database>(DATABASE)
        .query<{ type: string; payload: { data: object } }>(
          "SELECT type, payload FROM outbox WHERE payload->'data'->>'recordId' = $1 ORDER BY created_at",
          [recordId],
        )
    ).rows;

  beforeAll(async () => {
    container = await new GenericContainer('pgvector/pgvector:0.8.7-pg18-trixie')
      .withEnvironment({
        ...PASSWORDS,
        POSTGRES_USER: 'hub_admin',
        POSTGRES_DB: 'hub',
        HUB_SERVICES: 'records',
      })
      .withCopyFilesToContainer([
        {
          source: path('../../../infrastructure/postgres/init/10-hub-schemas.sh'),
          target: '/docker-entrypoint-initdb.d/10-hub-schemas.sh',
          mode: 0o755,
        },
      ])
      .withExposedPorts(5432)
      .withWaitStrategy(Wait.forSuccessfulCommand('pg_isready -h 127.0.0.1 -U hub_admin -d hub'))
      .start();
    ({ config, pairs } = await createTestConfig('records'));
    app = await startApp();
  });

  afterAll(async () => {
    await app.close();
    await container.stop();
  });

  it('refuses requests without a verified user', async () => {
    expect((await api('get', '/v1/records', {})).status).toBe(401);
    expect((await api('post', '/v1/records', {}, { type: 'note' })).status).toBe(401);
  });

  it('creates and reads a note and writes records.record.created', async () => {
    const note = await createNote('user-a', 'Groceries');
    expect(note).toMatchObject({ type: 'note', revision: 1, createdBy: 'user' });
    const read = await api('get', `/v1/records/${note.id}`, 'user-a');
    expect(NoteRecord.parse(read.body)).toEqual(note);
    const events = await outbox(note.id);
    expect(events).toEqual([
      {
        type: 'records.record.created',
        payload: expect.objectContaining({
          data: {
            recordId: note.id,
            recordType: 'note',
            revision: 1,
            changedFields: ['title', 'body'],
            createdBy: 'user',
          },
        }),
      },
    ]);
    expect(JSON.stringify(events)).not.toContain('Groceries');
  });

  it('lists the own notes newest first with a cursor', async () => {
    for (const title of ['one', 'two', 'three']) {
      await createNote('user-list', title);
    }
    const first = RecordPage.parse((await api('get', '/v1/records?limit=2', 'user-list')).body);
    expect(first.items.map((item) => item.fields.title)).toEqual(['three', 'two']);
    const next = await api('get', `/v1/records?limit=2&cursor=${first.nextCursor}`, 'user-list');
    expect(RecordPage.parse(next.body)).toMatchObject({
      items: [{ fields: { title: 'one' } }],
      nextCursor: null,
    });
    expect((await api('get', '/v1/records?cursor=bad', 'user-list')).status).toBe(400);
  });

  it('saves a second version, lists versions and refuses a stale base revision', async () => {
    const note = await createNote('user-a', 'Plan');
    const url = `/v1/records/${note.id}`;
    const updated = await api('patch', url, 'user-a', {
      baseRevision: 1,
      fields: { body: 'second' },
    });
    expect(NoteRecord.parse(updated.body)).toMatchObject({
      revision: 2,
      fields: { title: 'Plan', body: 'second' },
      createdAt: note.createdAt,
    });
    const stale = await api('patch', url, 'user-a', { baseRevision: 1, fields: { body: 'lost' } });
    expect(stale.status).toBe(409);
    const page = VersionPage.parse((await api('get', `${url}/history?limit=1`, 'user-a')).body);
    expect(page.items.map((item) => item.revision)).toEqual([2]);
    const rest = await api('get', `${url}/history?cursor=${page.nextCursor}`, 'user-a');
    expect(VersionPage.parse(rest.body)).toMatchObject({
      items: [{ recordId: note.id, revision: 1, fields: note.fields }],
      nextCursor: null,
    });
    expect((await outbox(note.id))[1]).toMatchObject({
      type: 'records.record.updated',
      payload: { data: { revision: 2, changedFields: ['body'], updatedBy: 'user' } },
    });
  });

  it('answers 409, never 404, to every loser of parallel PATCHes on one base revision', async () => {
    for (let round = 0; round < 5; round += 1) {
      const note = await createNote('user-race', `Race ${round}`);
      const url = `/v1/records/${note.id}`;
      const headers = await as('user-race');
      const responses = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          api('patch', url, headers, { baseRevision: 1, fields: { body: `writer ${i}` } }),
        ),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 409, 409, 409, 409, 409,
      ]);
      expect((await api('get', `${url}/history`, headers)).body.items).toHaveLength(2);
    }
  });

  it('hides notes of other users', async () => {
    const note = await createNote('user-a', 'Private');
    const url = `/v1/records/${note.id}`;
    expect((await api('get', url, 'user-b')).status).toBe(404);
    expect((await api('get', `${url}/history`, 'user-b')).status).toBe(404);
    const patch = await api('patch', url, 'user-b', {
      baseRevision: 1,
      fields: { title: 'Taken' },
    });
    expect(patch.status).toBe(404);
    expect((await api('get', '/v1/records', 'user-b')).body).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('accepts a body of 50 000 three-byte characters and refuses one more', async () => {
    await createNote('user-a', 'Long', '€'.repeat(50_000));
    const tooLong = { type: 'note', fields: { title: 'Long', body: '€'.repeat(50_001) } };
    expect((await api('post', '/v1/records', 'user-a', tooLong)).status).toBe(400);
  });

  it('refuses text Postgres cannot store and keeps emoji and CJK', async () => {
    const note = await createNote('user-a', 'Emoji 📝 and 日本語', 'Body 🎉 中文');
    expect(note.fields).toEqual({ title: 'Emoji 📝 and 日本語', body: 'Body 🎉 中文' });
    const url = `/v1/records/${note.id}`;
    for (const bad of ['before\u0000after', 'lone \ud800 surrogate', 'lone \udfff low']) {
      const created = await api('post', '/v1/records', 'user-a', {
        type: 'note',
        fields: { title: 'Bad', body: bad },
      });
      expect(created.status).toBe(400);
      const titled = await api('post', '/v1/records', 'user-a', {
        type: 'note',
        fields: { title: bad, body: '' },
      });
      expect(titled.status).toBe(400);
      const patched = await api('patch', url, 'user-a', { baseRevision: 1, fields: { body: bad } });
      expect(patched.status).toBe(400);
    }
    expect((await api('get', url, 'user-a')).body).toMatchObject({ revision: 1 });
  });

  it('lets only ai create notes, and only for a user', async () => {
    const body = { type: 'note', fields: { title: 'From chat', body: '' } };
    const write = [SCOPES.records.write];
    const created = await api(
      'post',
      '/v1/records',
      await serviceToken('ai', write, 'user-ai'),
      body,
    );
    expect(created.body).toMatchObject({ createdBy: 'ai' });
    expect((await api('get', `/v1/records/${created.body.id}`, 'user-ai')).status).toBe(200);
    for (const [caller, scopes, actingUserId] of [
      ['auth', write, 'user-ai'],
      ['ai', [], 'user-ai'],
      ['ai', write, undefined],
    ] as const) {
      const headers = await serviceToken(caller, [...scopes], actingUserId);
      expect((await api('post', '/v1/records', headers, body)).status).toBe(403);
    }
    const both = { ...(await as('user-a')), ...(await serviceToken('ai', write, 'user-b')) };
    expect((await api('post', '/v1/records', both, body)).status).toBe(401);
  });

  it('user token with act claim: act ignored, owner is the token user', async () => {
    const assertion = await new SignJWT({ kind: 'user', did: 'device-1', act: { sub: 'user-b' } })
      .setProtectedHeader({ alg: TOKEN_ALGORITHM, kid: 'auth', typ: 'JWT' })
      .setIssuer('auth')
      .setSubject('user-a')
      .setAudience(IDENTITY_ASSERTION_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('60s')
      .setJti(randomUUID())
      .sign(await importJWK(pairs.auth!.privateJwk, TOKEN_ALGORITHM));
    const headers = {
      'x-hub-user-id': 'user-a',
      'x-hub-device-id': 'device-1',
      'x-hub-identity': assertion,
    };
    const created = await api('post', '/v1/records', headers, {
      type: 'note',
      fields: { title: 'Mine', body: '' },
    });
    expect(created.body).toMatchObject({ createdBy: 'user' });
    expect((await api('get', `/v1/records/${created.body.id}`, 'user-b')).status).toBe(404);
  });

  it('writes neither the record nor its event when the transaction rolls back', async () => {
    const db = app.get<Database>(DATABASE);
    const count = async () =>
      (
        await db.query(
          'SELECT (SELECT count(*) FROM records) AS r, (SELECT count(*) FROM outbox) AS o',
        )
      ).rows[0];
    const before = await count();
    const author = { ownerId: 'user-rollback', createdBy: 'user' } as const;
    const failing = db.transaction(async (tx) => {
      await app.get(NotesStore).create(tx, author, { title: 'x', body: '' });
      throw new Error('rollback');
    });
    await expect(failing).rejects.toThrow('rollback');
    expect(await count()).toEqual(before);
  });

  it('lets the records role add versions but never change or delete them', async () => {
    const note = await createNote('user-history', 'Kept');
    await api('patch', `/v1/records/${note.id}`, 'user-history', {
      baseRevision: 1,
      fields: { body: 'second' },
    });
    const db = app.get<Database>(DATABASE);
    const versions = async () =>
      (await db.query('SELECT * FROM record_versions ORDER BY record_id, revision')).rows;
    const stored = await versions();
    expect((await db.query('SELECT current_user AS role')).rows).toEqual([{ role: 'svc_records' }]);
    for (const statement of [
      "UPDATE record_versions SET fields = '{}'",
      'DELETE FROM record_versions',
      'TRUNCATE record_versions',
      'TRUNCATE records CASCADE',
    ]) {
      await expect(db.query(statement)).rejects.toThrow('record_versions is append-only');
    }
    expect(await versions()).toEqual(stored);
  });

  it('keeps notes and versions across a restart of the service and the database', async () => {
    const note = await createNote('user-restart', 'Survivor');
    const url = `/v1/records/${note.id}`;
    await api('patch', url, 'user-restart', { baseRevision: 1, fields: { title: 'Survivor 2' } });
    await app.close();
    await container.restart();
    app = await startApp();
    const read = await api('get', url, 'user-restart');
    expect(read.body).toMatchObject({ revision: 2, fields: { title: 'Survivor 2' } });
    expect((await api('get', `${url}/history`, 'user-restart')).body.items).toHaveLength(2);
  });
});
