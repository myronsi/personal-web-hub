# @hub/service-kit

Building blocks for the NestJS services: configuration, JSON logs with request ids, the auth
guard, problem+json errors, `/healthz`, the database with schema-only migrations, the outbox
and its relay, the pg-boss bus and the idempotent consumer. Decisions: ADR 031–036.
A runnable example service lives in `example/` (see its README) and is tested in
`test/example-service.test.ts`.

## Wiring a service

```ts
import 'reflect-metadata';
const config = loadServiceConfig();
await runService(AppModule.register({ config }), {
  config,
  migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
});
```

- `loadServiceConfig()` validates the environment (`serviceEnvSchema`); error messages name
  the variables but never print their values.
- `runService` is the container entry point: it applies the service-kit migrations and then
  the service's own (in its schema only), creates the Nest app with JSON logs, calls
  `configureApp` and listens. `configureApp(app)` applies the Express settings every service
  shares (client IPs are never used for authentication); call it on test apps too.
- `ServiceKitModule.forRoot({ config, healthChecks?, outbox?, background? })` provides the
  config, logger, database, token issuer and verifier, the global auth guard, the problem+json
  filter, the request-id middleware, `/healthz`, the outbox, its relay and the event consumer.
  With `background: true` (default) it starts the bus, the consumers and the relay when the
  application boots and stops them on shutdown; tests pass `false`.
- Injection tokens: `SERVICE_CONFIG`, `LOGGER`, `DATABASE`, `EVENT_BUS`, `HEALTH_CHECKS`; classes
  `Outbox`, `OutboxRelay`, `EventConsumer`, `TokenIssuer`, `TokenVerifier`.

### Environment

| Variable                                | Meaning                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------ |
| `SERVICE_NAME`                          | The service, e.g. `records`.                                                               |
| `NODE_ENV`, `HOST`, `PORT`, `LOG_LEVEL` | Defaults `production`, `0.0.0.0`, `3000`, `info`.                                          |
| `DATABASE_URL`                          | Connection of the service's own role `svc_<service>`, which has rights only on its schema. |
| `DATABASE_SCHEMA`                       | Defaults to `SERVICE_NAME`; a plain identifier.                                            |
| `BUS_DATABASE_URL`                      | Connection of the shared role `hub_bus` that owns the pg-boss schema.                      |
| `BUS_SCHEMA`                            | Default `pgboss`.                                                                          |
| `SERVICE_JWT_PRIVATE_JWK`               | This service's Ed25519 private key as one line of JSON.                                    |
| `HUB_TRUSTED_JWKS`                      | Public JWKs of trusted issuers, `{"auth": {…}, "ai": {…}}`; must include `auth`.           |

`pnpm --filter @hub/service-kit build && pnpm --filter @hub/service-kit keygen <service>`
prints a new key pair. The private JWK goes into that service's `SERVICE_JWT_PRIVATE_JWK`, the
public JWK into `HUB_TRUSTED_JWKS` of every service. The output is a secret: write it to `.env`,
never into the repository or a CI log.

## Authentication (ADR 031)

`HubAuthGuard` is global:

- `Authorization: Bearer <service JWT>` is an internal call: the token must be signed by a
  trusted service, addressed to this service and carry the required scopes;
- otherwise the request must carry `x-hub-identity` signed by auth, and `x-hub-user-id` /
  `x-hub-device-id` must match its claims;
- a request with both `Authorization` and any identity header is refused with 401: Traefik
  removes client tokens after ForwardAuth (`hub-strip-credentials`), so both together mean a
  broken gateway chain or a forged request;
- non-HTTP contexts are refused unless the handler is `@Public()`;
- a refusal is a 401 or 403 problem; the reason goes only to the server log.

Decorators:

| Decorator                             | Effect                                                                                          |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| none                                  | The user only: internal callers must be allowed explicitly.                                     |
| `@AllowPrincipals('user', 'service')` | Which principals may call the handler.                                                          |
| `@RequireScopes('records:read')`      | Scopes a service token must carry; the user principal is not affected.                          |
| `@InternalOnly('records:write')`      | Only other services, with these scopes.                                                         |
| `@Public()`                           | No authentication (only `/healthz`, sign-in and similar).                                       |
| `@CurrentPrincipal() p: Principal`    | `{ kind: 'user', userId, deviceId? }` or `{ kind: 'service', service, scopes, actingUserId? }`. |

`TokenIssuer` signs with this service's key: `issueServiceToken({ audience, scopes?,
actingUserId?, ttlSeconds? })` for internal calls (keep scopes as narrow as the call needs);
`issueIdentityAssertion({ userId, deviceId? })` only in auth, for `/v1/auth/verify`.
`TokenVerifier` checks both kinds against `HUB_TRUSTED_JWKS`. `generateServiceKeyPair()` makes
an Ed25519 pair.

## HTTP helpers

- `ZodValidationPipe(schema)` validates a body, query or param:
  `@Body(new ZodValidationPipe(CreateNoteSchema)) body: CreateNote`; failures become 400 with
  field errors.
- `ProblemError(status, { type?, title?, detail?, … })` can be thrown anywhere; the filter
  answers with that problem document. `toProblem` converts any thrown value; unknown errors
  never leak their message or stack, the response carries the `requestId`.
- Request context: the middleware accepts a well-formed `x-request-id` (or makes a UUID v7)
  and continues or starts a W3C `traceparent`, echoes the request id in the response and runs
  the request inside an `AsyncLocalStorage` context. `getRequestContext()`,
  `propagationHeaders()` for outgoing calls.
- `ServiceClient({ target, baseUrl, issuer, fetch?, timeoutMs? })` — internal calls over the
  Docker network: `request<T>(method, path, { body?, scopes?, actingUserId?, signal? })` adds a
  fresh service token (audience = `target`), `x-request-id` and `traceparent`, parses JSON and
  turns problem responses into `ServiceCallError`. Default timeout 10 s.
- `GET /healthz`: 200 `{status:"ok"}` or 503 `{status:"fail"}` with per-check results and no
  error details (heartbeat logs are public); every check times out after 2 s. Not routed
  through Traefik. `databaseHealthCheck(db)` is built in; extra checks via `healthChecks`.

## Logs (ADR 035)

`createLogger({ service, level?, destination? })` returns pino; every line carries `service`,
and inside a request or event handler also `requestId` and `traceId`, so a request can be
followed across services with `docker compose logs | grep <id>`. Authorization and cookie
headers, `x-hub-identity` and `set-cookie` are redacted, and so is any key named `password`,
`passphrase`, `token`, `accessToken`, `refreshToken`, `secret`, `privateJwk`, `authorization`,
`cookie` or `apiKey` at any depth (`censorSensitive`). `PinoNestLogger` makes Nest's own logs JSON lines too.

## Database and migrations (ADR 033)

- `Queryable` is anything that runs SQL (the pool or the client of an open transaction);
  `Database.transaction(fn)` hands out a `Queryable` bound to one transaction: write the domain
  change and `outbox.enqueue(tx, …)` through the same `tx`.
- `PgDatabase` — node-postgres pool whose connections use `search_path = <schema>, extensions`,
  so the service addresses its own tables unqualified and can use the pgvector type.
- Migrations: `loadMigrations(dir)` reads `NNNN_name.sql` ordered by name; a migration's id is
  its file name without `.sql`. `runMigrations({ db, migrations: [...serviceKitMigrations,
...own], log? })` applies pending ones in one transaction under an advisory lock (safe when
  several replicas start together), records them with SHA-256 in `schema_migrations` and fails
  if an applied file changed. `serviceKitMigrations` creates `outbox` and `processed_events`.
- `findSchemaViolations(sql, schema)` is a static safety net against `search_path`, schema
  DDL, roles, extensions, grants and other schemas; the real boundary is the database role.
- Statements that cannot run in a transaction (`CREATE INDEX CONCURRENTLY`) are not supported.

## Events (ADR 006, 032)

- `Outbox.enqueue(tx, type, data)` validates the event against `@hub/contracts` and stores it
  in the service's `outbox` table inside the caller's transaction: the event exists if and only
  if the change was committed. A service may only publish events with its own prefix. Call
  `relay.wake()` after the commit.
- `OutboxRelay` reads pending rows (`FOR UPDATE SKIP LOCKED`, so several instances share the
  work), publishes each event and marks it sent; on failure it records the error and retries
  with exponential backoff and ±20 % jitter. Rows are never dropped: a growing number of unsent
  rows is a health signal. Options and defaults: `batchSize` 50, `pollIntervalMs` 1000,
  `retryBaseMs` 1000, `retryMaxMs` 5 min, `retentionSeconds` 7 days for sent rows,
  `purgeIntervalMs` 1 hour.
- `EventBus` is the transport; `PgBossBus({ service, logger, connectionString | boss, schema?,
bossOptions? })` implements it with pg-boss pub/sub: one job per subscribed queue
  `<consumer>/<eventType>` (`queueName`), the event id as job id. Failed deliveries are retried
  10 times (5 s … 10 min), then go to `<service>/dead-letter`, kept 30 days. The `pgboss` schema
  is created by `infrastructure/postgres` and owned by the bus role. `bossOptions` passes extra
  pg-boss settings, e.g. `{ schedule: true }` in notifications. NATS JetStream can replace it
  behind the same interface.
- `EventConsumer.on(type, handler, { versions?, retryLimit?, concurrency? })` registers a
  handler; register in `onModuleInit` of a provider, the module subscribes them at bootstrap.
  For every delivery, in one transaction of the service database, it inserts
  `(consumer, event id)` into `processed_events`; if it was already there the delivery is a
  duplicate and is acknowledged, otherwise the handler runs with that `tx`. Versions the
  handler does not list (default `[1]`) are skipped, e.g. during a version transition. A
  handler that throws makes the bus retry. `consume(raw)` returns `'handled' | 'duplicate' |
'skipped'`.

## Testing (ADR 036)

`@hub/service-kit/testing`:

- `createTestKeys(services)` — key pairs plus the `trusted` map every service would get;
  `createTestConfig(service)` — a complete `ServiceConfig` whose URLs point nowhere;
- `forwardAuthHeaders(authPair, { userId, deviceId? })` — headers Traefik would add after
  ForwardAuth; `serviceAuthHeaders(callerPair, caller, target, scopes?)`;
- `InMemoryBus` — records published events and delivers them to subscribed handlers;
- `RecordingDatabase` — records SQL and answers through `respond` (default: no rows).

`@hub/service-kit/testing/pglite`: `PgliteDatabase.create(schema)` — Postgres compiled to
WebAssembly in the test process, no Docker. One session, so transactions run one after
another. Like node-postgres, a query without parameters may hold several statements (used by
migrations); with parameters it is one prepared statement. `@electric-sql/pglite` is an
optional peer dependency.

Test setup in this package:

- `vitest.config.ts` uses Vite's built-in oxc transformer with legacy decorators and decorator
  metadata, which NestJS needs, and points `@hub/service-kit` imports of the example at the
  sources so tests share one copy.
- `pnpm test:integration` (`vitest.integration.config.ts`) runs `test/integration/` against a
  real Postgres in Docker (testcontainers) with the actual `infrastructure/postgres` init
  script and the image from `compose.yaml`; without a Docker daemon the suite is skipped with
  a message.
