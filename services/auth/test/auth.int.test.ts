import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  SessionResponseSchema,
  TotpEnrolmentResponseSchema,
  type SessionResponse,
} from '@hub/contracts/api/auth';
import {
  configureApp,
  createLogger,
  CurrentPrincipal,
  DATABASE,
  EVENT_BUS,
  LOGGER,
  TokenIssuer,
  type Database,
  type Principal,
  type ServiceConfig,
} from '@hub/service-kit';
import { createTestConfig, InMemoryBus } from '@hub/service-kit/testing';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { decodeJwt, decodeProtectedHeader, importJWK, SignJWT, type JWTPayload } from 'jose';
import request from 'supertest';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  forwardThroughChain,
  loadTraefikMiddlewares,
} from '../../../packages/service-kit/test/support/traefik-gateway.js';
import { AppModule } from '../src/app.module.js';
import { hotp, TOTP_PERIOD_SECONDS } from '../src/totp.js';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const PASSWORDS = {
  POSTGRES_PASSWORD: 'admin-test-only',
  HUB_BUS_DB_PASSWORD: 'bus-test-only',
  AUTH_DB_PASSWORD: 'auth-test-only',
  AUTH_OWNER_DB_PASSWORD: 'auth-owner-test-only',
};
const TOTP_KEY = new Uint8Array(32).fill(3);
const device = { name: 'Test laptop', platform: 'linux' } as const;
const middlewares = loadTraefikMiddlewares({ HUB_CORS_ORIGINS: 'tauri://localhost' });

const probeCalls: Principal[] = [];

@Controller('v1/probe')
class ProbeController {
  @Get()
  seen(@CurrentPrincipal() principal: Principal): Principal {
    probeCalls.push(principal);
    return principal;
  }
}

function fromBase32(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let value = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const char of text) {
    value = ((value << 5) | alphabet.indexOf(char)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

async function runMigrationStep(env: Record<string, string>) {
  const saved = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  try {
    await import('../src/migrate.js');
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    }
  }
}

const codeFor = (secret: string, stepOffset = 0) =>
  hotp(fromBase32(secret), Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS) + stepOffset);

describe.skipIf(!inject('dockerAvailable'))('auth on real Postgres', () => {
  let container: StartedTestContainer;
  let config: ServiceConfig;
  let pairs: Awaited<ReturnType<typeof createTestConfig>>['pairs'];
  let app: INestApplication;
  const logLines: string[] = [];

  const http = () => request(app.getHttpServer());
  const db = () => app.get<Database>(DATABASE);

  async function throughGateway(clientHeaders: Record<string, string>) {
    const forwarded = await forwardThroughChain(
      middlewares,
      'hub-secure',
      clientHeaders,
      async (toAuth) => {
        const response = await http().get('/v1/auth/verify').set(toAuth);
        if (response.status !== 200) {
          return undefined;
        }
        const headers = response.headers as Record<string, string>;
        return {
          'X-Hub-User-Id': headers['x-hub-user-id'] ?? '',
          'X-Hub-Device-Id': headers['x-hub-device-id'] ?? '',
          'X-Hub-Identity': headers['x-hub-identity'] ?? '',
        };
      },
    );
    return forwarded ? http().get('/v1/probe').set(forwarded) : undefined;
  }

  async function signed(service: string, claims: JWTPayload, typ: string, ttl = '600s') {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA', kid: service, typ })
      .setIssuedAt(claims.iat)
      .setExpirationTime(ttl)
      .setJti(randomUUID())
      .sign(await importJWK(pairs[service]!.privateJwk, 'EdDSA'));
  }

  const login = (code: string) =>
    http()
      .post('/v1/auth/login')
      .send({ code, device: { name: 'Phone', platform: 'android' } });

  const refresh = (body?: object, cookie?: string) => {
    const call = http().post('/v1/auth/refresh');
    if (cookie !== undefined) {
      call.set('Cookie', cookie);
    }
    return body === undefined ? call : call.send(body);
  };

  const audit = async () =>
    (
      await db().query<{ type: string; data: Record<string, string> }>(
        'SELECT type, data FROM audit_log ORDER BY id',
      )
    ).rows.map(({ type, data }) => `${type} ${data.reason ?? data.method ?? data.platform}`);

  async function enrol() {
    const response = await http().post('/v1/auth/totp/enrol');
    expect(response.status).toBe(201);
    return TotpEnrolmentResponseSchema.parse(response.body);
  }

  beforeAll(async () => {
    container = await new GenericContainer('pgvector/pgvector:0.8.7-pg18-trixie')
      .withEnvironment({
        ...PASSWORDS,
        POSTGRES_USER: 'hub_admin',
        POSTGRES_DB: 'hub',
        HUB_SERVICES: 'auth',
        HUB_OWNER_SERVICES: 'auth',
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
    ({ config, pairs } = await createTestConfig('auth'));
    const url = new URL(`postgres://${container.getHost()}/hub`);
    url.port = String(container.getMappedPort(5432));
    url.username = 'own_auth';
    url.password = PASSWORDS.AUTH_OWNER_DB_PASSWORD;
    await runMigrationStep({ SERVICE_NAME: 'auth', DATABASE_URL: url.href, LOG_LEVEL: 'silent' });
    url.username = 'svc_auth';
    url.password = PASSWORDS.AUTH_DB_PASSWORD;
    config = { ...config, database: { url: url.href, schema: 'auth' } };
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        logLines.push(chunk.toString());
        callback();
      },
    });
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register({ config, totpKey: TOTP_KEY, background: false })],
      controllers: [ProbeController],
    })
      .overrideProvider(EVENT_BUS)
      .useValue(new InMemoryBus())
      .overrideProvider(LOGGER)
      .useValue(createLogger({ service: 'auth', level: 'debug', destination }))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await container.stop();
  });

  const secrets: string[] = [];
  const codes: string[] = [];
  let session: SessionResponse;
  let ownerSecret: string;
  let ownerCode: string;
  let second: SessionResponse;

  it('enrols the first device and signs it in with a code', async () => {
    const replaced = await enrol();
    const enrolment = await enrol();
    expect(enrolment.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(new URL(enrolment.otpauthUri).searchParams.get('secret')).toBe(enrolment.secret);
    const minutesLeft = (Date.parse(enrolment.expiresAt) - Date.now()) / 60_000;
    expect(minutesLeft).toBeGreaterThan(9);
    expect(minutesLeft).toBeLessThanOrEqual(10);

    const confirm = (body: object) => http().post('/v1/auth/totp/confirm').send(body);
    const good = { enrolmentId: enrolment.enrolmentId, code: codeFor(enrolment.secret), device };
    expect((await confirm({ ...good, enrolmentId: replaced.enrolmentId })).status).toBe(404);
    expect((await confirm({ ...good, enrolmentId: randomUUID() })).status).toBe(404);
    expect((await confirm({ ...good, code: codeFor(enrolment.secret, 3) })).status).toBe(401);
    expect((await confirm({ ...good, code: '12345' })).status).toBe(400);
    expect((await confirm({ ...good, device: { name: '', platform: 'linux' } })).status).toBe(400);

    const response = await confirm(good);
    expect(response.status).toBe(200);
    session = SessionResponseSchema.parse(response.body);
    expect(session).toMatchObject({ tokenType: 'Bearer', expiresIn: 600 });
    expect(response.headers['set-cookie']).toEqual([
      `hub_refresh=${session.deviceToken}; HttpOnly; Secure; SameSite=Strict; Path=/v1/auth/refresh; Max-Age=7776000`,
    ]);
    secrets.push(enrolment.secret, session.deviceToken, session.accessToken);
    codes.push(good.code);
    expect((await confirm(good)).status).toBe(409);
  });

  it('refuses a new enrolment once the owner exists', async () => {
    expect((await http().post('/v1/auth/totp/enrol')).status).toBe(409);
  });

  it('refuses an expired enrolment', async () => {
    await db().query('DELETE FROM devices');
    await db().query('DELETE FROM totp_credentials');
    await db().query('DELETE FROM users');
    const enrolment = await enrol();
    await db().query("UPDATE totp_enrolments SET expires_at = now() - interval '1 second'");
    const response = await http()
      .post('/v1/auth/totp/confirm')
      .send({ enrolmentId: enrolment.enrolmentId, code: codeFor(enrolment.secret), device });
    expect(response.status).toBe(404);
    secrets.push(enrolment.secret);
  });

  it('keeps one of parallel enrolments, and one of parallel confirmations of it wins', async () => {
    const parallel = await Promise.all(Array.from({ length: 4 }, () => enrol()));
    const { rows: pending } = await db().query<{ id: string }>('SELECT id FROM totp_enrolments');
    expect(pending).toHaveLength(1);
    const kept = parallel.find(({ enrolmentId }) => enrolmentId === pending[0]?.id);
    expect(kept).toBeDefined();
    const enrolmentId = kept?.enrolmentId ?? '';
    const code = codeFor(kept?.secret ?? '');
    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        http().post('/v1/auth/totp/confirm').send({ enrolmentId, code, device }),
      ),
    );
    const statuses = answers.map(({ status }) => status).sort();
    expect(statuses).toEqual([200, 409, 409, 409]);
    const winner = answers.find(({ status }) => status === 200);
    session = SessionResponseSchema.parse(winner?.body);
    ownerSecret = kept?.secret ?? '';
    ownerCode = code;
    secrets.push(...parallel.map(({ secret }) => secret), session.deviceToken, session.accessToken);
    codes.push(code);
  });

  it('issues a 10 minute access token for the device, without act', () => {
    const header = decodeProtectedHeader(session.accessToken);
    expect(header).toMatchObject({ alg: 'EdDSA', kid: 'auth', typ: 'at+jwt' });
    const claims = decodeJwt(session.accessToken);
    expect(claims).toMatchObject({
      iss: 'auth',
      aud: 'hub-access',
      kind: 'access',
      sub: session.userId,
      did: session.deviceId,
    });
    expect(claims).not.toHaveProperty('act');
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(600);
  });

  it('lets a valid access token through the gateway with the verified identity', async () => {
    const before = probeCalls.length;
    const response = await throughGateway({ Authorization: `Bearer ${session.accessToken}` });
    expect(response?.status).toBe(200);
    expect(probeCalls.slice(before)).toEqual([
      { kind: 'user', userId: session.userId, deviceId: session.deviceId },
    ]);
    const verify = await http()
      .get('/v1/auth/verify')
      .set('Authorization', `Bearer ${session.accessToken}`);
    expect(decodeJwt(verify.headers['x-hub-identity'] as string)).not.toHaveProperty('act');
  });

  it('never lets a forged, expired or wrong kind of token reach a service', async () => {
    const claims = { iss: 'auth', aud: 'hub-access', kind: 'access', sub: session.userId };
    const access = { ...claims, did: session.deviceId };
    const identity = await (
      await TokenIssuer.create('auth', pairs.auth!.privateJwk)
    ).issueIdentityAssertion({ userId: session.userId, deviceId: session.deviceId });
    const serviceToken = await (
      await TokenIssuer.create('ai', pairs.ai!.privateJwk)
    ).issueServiceToken({ audience: 'auth' });
    const refused: Record<string, Record<string, string>> = {
      'no credentials': {},
      'garbage token': { Authorization: 'Bearer not.a.token' },
      'not a bearer token': { Authorization: `Basic ${session.accessToken}` },
      'signed by another key': {
        Authorization: `Bearer ${await signed('ai', { ...access, iss: 'auth' }, 'at+jwt')}`,
      },
      expired: { Authorization: `Bearer ${await signed('auth', access, 'at+jwt', '-60s')}` },
      'issued 11 minutes ago, not yet expired': {
        Authorization: `Bearer ${await signed('auth', { ...access, iat: Math.floor(Date.now() / 1000) - 660 }, 'at+jwt')}`,
      },
      'identity assertion as access token': { Authorization: `Bearer ${identity}` },
      'audience of identity assertions': {
        Authorization: `Bearer ${await signed('auth', { ...access, aud: 'hub' }, 'at+jwt')}`,
      },
      'with an act claim': {
        Authorization: `Bearer ${await signed('auth', { ...access, act: { sub: 'x' } }, 'at+jwt')}`,
      },
      'without a device': { Authorization: `Bearer ${await signed('auth', claims, 'at+jwt')}` },
      'plain JWT type': { Authorization: `Bearer ${await signed('auth', access, 'JWT')}` },
      'service token': { Authorization: `Bearer ${serviceToken}` },
      'refresh cookie only': { Cookie: `hub_refresh=${session.deviceToken}` },
      'forged identity headers': {
        'X-Hub-User-Id': session.userId,
        'X-Hub-Device-Id': session.deviceId,
        'X-Hub-Identity': identity,
      },
    };
    const before = probeCalls.length;
    for (const [name, headers] of Object.entries(refused)) {
      const response = await throughGateway(headers);
      expect(response, name).toBeUndefined();
      const direct = await http().get('/v1/auth/verify').set(headers);
      expect(direct.status, name).toBe(401);
      expect(direct.headers['content-type'], name).toMatch(/application\/problem\+json/);
    }
    expect(probeCalls.length).toBe(before);
  });

  it('signs in a second device with a new code, and a code works once', async () => {
    expect((await login(ownerCode)).status).toBe(401);
    expect((await login('12345')).status).toBe(400);
    const code = codeFor(ownerSecret, 1);
    const response = await login(code);
    expect(response.status).toBe(200);
    expect((await login(code)).status).toBe(401);
    codes.push(code);
    second = SessionResponseSchema.parse(response.body);
    expect(second.userId).toBe(session.userId);
    expect(second.deviceId).not.toBe(session.deviceId);
    expect(response.headers['set-cookie']?.[0]).toContain(`hub_refresh=${second.deviceToken};`);
    const probe = await throughGateway({ Authorization: `Bearer ${second.accessToken}` });
    expect(probe?.body).toMatchObject({ deviceId: second.deviceId });
    secrets.push(second.deviceToken, second.accessToken);
    expect(await audit()).toEqual([
      'auth.login.failed invalid_code',
      'auth.device.registered linux',
      'auth.login.succeeded totp',
      'auth.device.registered linux',
      'auth.login.succeeded totp',
      'auth.login.failed invalid_code',
      'auth.device.registered android',
      'auth.login.succeeded totp',
      'auth.login.failed invalid_code',
    ]);
    const pairs = async (sql: string) =>
      (await db().query<{ type: string; data: unknown }>(sql)).rows
        .map(({ type, data }) => JSON.stringify([type, data]))
        .sort();
    expect(await pairs("SELECT type, payload -> 'data' AS data FROM outbox")).toEqual(
      await pairs('SELECT type, data FROM audit_log'),
    );
  });

  it('refreshes from the body or the cookie and rotates the device token', async () => {
    const byBody = await refresh({ deviceToken: second.deviceToken });
    expect(byBody.status).toBe(200);
    const rotated = SessionResponseSchema.parse(byBody.body);
    expect(rotated).toMatchObject({ userId: second.userId, deviceId: second.deviceId });
    expect(rotated.deviceToken).not.toBe(second.deviceToken);
    expect(byBody.headers['set-cookie']?.[0]).toContain(`hub_refresh=${rotated.deviceToken};`);
    const byCookie = await refresh(undefined, `theme=dark; hub_refresh=${rotated.deviceToken}`);
    expect(byCookie.status).toBe(200);
    const cookieSession = SessionResponseSchema.parse(byCookie.body);
    const token = cookieSession.deviceToken;
    const byBoth = await refresh({ deviceToken: token }, `hub_refresh=${token}`);
    expect(byBoth.status).toBe(200);
    second = SessionResponseSchema.parse(byBoth.body);
    const probe = await throughGateway({ Authorization: `Bearer ${second.accessToken}` });
    expect(probe?.status).toBe(200);
    secrets.push(rotated.deviceToken, token, second.deviceToken, second.accessToken);
  });

  it('answers 401 to a missing, malformed, unknown, mismatched or idle device token', async () => {
    const other = randomBytes(32).toString('base64url');
    const refused: Record<string, [object?, string?]> = {
      neither: [],
      'empty body': [{}],
      'short token': [{ deviceToken: 'abc' }],
      'not a string': [{ deviceToken: 42 }],
      'unknown token': [{ deviceToken: other }],
      'short cookie': [undefined, 'hub_refresh=abc'],
      'body and cookie differ': [{ deviceToken: second.deviceToken }, `hub_refresh=${other}`],
    };
    for (const [name, [body, cookie]] of Object.entries(refused)) {
      const response = await refresh(body, cookie);
      expect(response.status, name).toBe(401);
      expect(response.headers['content-type'], name).toMatch(/application\/problem\+json/);
    }
    const idle = (days: number) =>
      db().query(
        'UPDATE devices SET last_used_at = now() - make_interval(days => $1) WHERE id = $2',
        [days, second.deviceId],
      );
    await idle(91);
    expect((await refresh({ deviceToken: second.deviceToken })).status).toBe(401);
    await idle(89);
    const back = await refresh({ deviceToken: second.deviceToken });
    expect(back.status).toBe(200);
    second = SessionResponseSchema.parse(back.body);
    await db().query(
      "UPDATE devices SET last_used_at = last_used_at - interval '2 days' WHERE id = $1",
      [second.deviceId],
    );
    const later = await refresh({ deviceToken: second.deviceToken });
    expect(later.status).toBe(200);
    secrets.push(second.deviceToken, second.accessToken);
    second = SessionResponseSchema.parse(later.body);
    secrets.push(second.deviceToken, second.accessToken);
    expect((await audit()).slice(-8)).toEqual([
      ...Array<string>(7).fill('auth.login.failed invalid_token'),
      'auth.login.failed expired',
    ]);
  });

  const revokedAt = async (deviceId: string) =>
    (
      await db().query<{ revoked_at: Date | null }>(
        'SELECT revoked_at FROM devices WHERE id = $1',
        [deviceId],
      )
    ).rows[0]?.revoked_at;

  it('revokes the device when any replaced device token comes back', async () => {
    const stolen = second.deviceToken;
    const thief = SessionResponseSchema.parse((await refresh({ deviceToken: stolen })).body);
    const thiefAgain = SessionResponseSchema.parse(
      (await refresh({ deviceToken: thief.deviceToken })).body,
    );
    secrets.push(thief.deviceToken, thief.accessToken, thiefAgain.deviceToken);
    secrets.push(thiefAgain.accessToken);
    expect(await revokedAt(second.deviceId)).toBeNull();
    expect((await refresh({ deviceToken: stolen })).status).toBe(401);
    expect(await revokedAt(second.deviceId)).toBeInstanceOf(Date);
    expect((await refresh({ deviceToken: thiefAgain.deviceToken })).status).toBe(401);
    expect((await audit()).slice(-3)).toEqual([
      'auth.device.revoked security',
      'auth.login.failed revoked',
      'auth.login.failed revoked',
    ]);
    const first = await refresh({ deviceToken: session.deviceToken });
    expect(first.status).toBe(200);
    session = SessionResponseSchema.parse(first.body);
    secrets.push(session.deviceToken, session.accessToken);
  });

  it('lets one of parallel refreshes with one token win, and revokes the device', async () => {
    const shared = session.deviceToken;
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => refresh({ deviceToken: shared })),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 401, 401, 401]);
    session = SessionResponseSchema.parse(answers.find(({ status }) => status === 200)?.body);
    secrets.push(session.deviceToken, session.accessToken);
    expect(await revokedAt(session.deviceId)).toBeInstanceOf(Date);
    expect((await audit()).slice(-4)).toEqual([
      'auth.device.revoked security',
      ...Array<string>(3).fill('auth.login.failed revoked'),
    ]);
  });

  it('locks sign-in for 15 minutes after five wrong codes, even for the right code', async () => {
    await db().query("UPDATE audit_log SET at = at - interval '16 minutes'");
    await db().query('UPDATE totp_credentials SET last_step = 0');
    const wrong = codeFor(ownerSecret, 10);
    const statuses = await Promise.all(Array.from({ length: 8 }, () => login(wrong)));
    expect(statuses.map(({ status }) => status).sort()).toEqual([
      401, 401, 401, 401, 401, 429, 429, 429,
    ]);
    const locked = await login(codeFor(ownerSecret));
    expect(locked.status).toBe(429);
    expect(locked.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(890);
    expect(Number(locked.headers['retry-after'])).toBeLessThanOrEqual(900);
    const confirm = await http()
      .post('/v1/auth/totp/confirm')
      .send({ enrolmentId: randomUUID(), code: codeFor(ownerSecret), device });
    expect(confirm.status).toBe(429);
    expect((await audit()).slice(-5)).toEqual(Array<string>(5).fill('auth.login.failed locked'));
    await db().query(
      "UPDATE audit_log SET at = at - interval '15 minutes' WHERE data ->> 'reason' = 'invalid_code'",
    );
    const unlocked = await login(codeFor(ownerSecret));
    expect(unlocked.status).toBe(200);
    const last = SessionResponseSchema.parse(unlocked.body);
    secrets.push(last.deviceToken, last.accessToken);
  });

  it('keeps the TOTP secret encrypted and the device token hashed', async () => {
    const tables = [
      'users',
      'totp_enrolments',
      'totp_credentials',
      'devices',
      'replaced_device_tokens',
      'audit_log',
      'outbox',
    ];
    const rows = await Promise.all(
      tables.map(async (table) => (await db().query(`SELECT * FROM ${table}`)).rows),
    );
    const stored = JSON.stringify(rows, (_key, value: unknown) =>
      Buffer.isBuffer(value) ? value.toString('base64url') : value,
    );
    for (const secret of secrets) {
      expect(stored).not.toContain(secret);
    }
    const raw = fromBase32(ownerSecret);
    expect(stored).not.toContain(raw.toString('base64url'));
    expect(stored).not.toContain(raw.toString('hex'));
    const { rows: hashes } = await db().query<{ token_hash: Buffer }>(
      'SELECT token_hash FROM devices WHERE id = $1',
      [session.deviceId],
    );
    expect(hashes[0]?.token_hash).toHaveLength(32);
    expect(hashes[0]?.token_hash).toEqual(
      createHash('sha256').update(session.deviceToken).digest(),
    );
  });

  it('leaves the schema to own_auth and gives svc_auth only rows', async () => {
    const { rows } = await db().query<{ tablename: string; tableowner: string }>(
      "SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'auth' ORDER BY tablename",
    );
    expect(rows.map((row) => row.tablename)).toEqual(
      expect.arrayContaining(['audit_log', 'devices', 'outbox', 'replaced_device_tokens']),
    );
    expect(new Set(rows.map((row) => row.tableowner))).toEqual(new Set(['own_auth']));
    for (const statement of [
      'ALTER TABLE devices ADD COLUMN extra text',
      'DROP TABLE audit_log',
      'TRUNCATE audit_log',
      'CREATE TABLE extra (id integer)',
      'SELECT * FROM schema_migrations',
    ]) {
      await expect(db().query(statement), statement).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('writes no secret, code or token into the log', () => {
    const log = logLines.join('');
    expect(log).toContain('request completed');
    for (const secret of secrets) {
      expect(log).not.toContain(secret);
    }
    for (const code of codes) {
      expect(log).not.toMatch(new RegExp(`(?<![0-9A-Za-z])${code}(?![0-9A-Za-z])`));
    }
  });
});
