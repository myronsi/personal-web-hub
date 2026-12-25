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
await runService(AppModule.register({ config }), { config });
```

The migration step is its own entry point, `migrate.ts`, run before the service starts:

```ts
import 'reflect-metadata';
await migrate(loadMigrationConfig(), fileURLToPath(new URL('../migrations', import.meta.url)));
```

- `loadServiceConfig()` validates the environment (`serviceEnvSchema`); error messages name
  the variables but never print their values.
- `loadMigrationConfig()` reads only `SERVICE_NAME`, `DATABASE_URL` (the schema owner),
  `DATABASE_SCHEMA`, `LOG_LEVEL` and `DATABASE_CONNECT_TIMEOUT_MS`.
- `migrate` applies the service-kit migrations and then the service's own (in its schema only).
- `runService` is the container entry point: it creates the Nest app with JSON logs, calls
  `configureApp` and listens. It does not migrate. `configureApp(app)` applies the Express settings every service
  shares (client IPs are never used for authentication); call it on test apps too.
- `ServiceKitModule.forRoot({ config, healthChecks?, health?, outbox?, subscriptions?, background? })`
  provides the
  config, logger, database, token issuer and verifier, the global auth guard, the problem+json
  filter, the request-id middleware, `/healthz`, the outbox, its relay and the event consumer.
  With `background: true` (default) it starts the bus, the consumers and the relay when the
  application boots and stops them on shutdown; tests pass `false`.
- Injection tokens: `SERVICE_CONFIG`, `LOGGER`, `DATABASE`, `EVENT_BUS`, `JOBS`, `HEALTH_CHECKS`; classes
  `Outbox`, `OutboxRelay`, `EventConsumer`, `TokenIssuer`, `TokenVerifier`.

### Environment

| Variable                                | Meaning                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------ |
| `SERVICE_NAME`                          | The service, e.g. `records`.                                                               |
| `SERVICE_VERSION`                       | Reported by `/healthz`; set by the image build, default `dev`.                             |
| `NODE_ENV`, `HOST`, `PORT`, `LOG_LEVEL` | Defaults `production`, `0.0.0.0`, `3000`, `info`.                                          |
| `DATABASE_URL`                          | Connection of the service's own role `svc_<service>`, which has rights only on its schema. |
| `DATABASE_SCHEMA`                       | Defaults to `SERVICE_NAME`; a plain identifier.                                            |
| `DATABASE_CONNECT_TIMEOUT_MS`           | Longest wait for a new or a free connection, 100 to 60000; default 3000.                   |
| `DATABASE_QUERY_TIMEOUT_MS`             | Longest wait for one query, 100 to 600000; default 5000.                                   |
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
  field errors. This is the only source of 400 from zod: any other `ZodError` that reaches the
  filter (an invalid event in `Outbox.enqueue`, a bad response) is a bug and answers 500 without
  details.
- `ProblemError(status, { type?, title?, detail?, … })` can be thrown anywhere; the filter
  answers with that problem document. `toProblem` converts any thrown value; unknown errors
  never leak their message or stack, the response carries the `requestId`.
- Request context: the middleware accepts a well-formed `x-request-id` (or makes a UUID v7)
  and continues or starts a W3C `traceparent`, echoes the request id in the response and runs
  the request inside an `AsyncLocalStorage` context. `getRequestContext()`,
  `propagationHeaders()` for outgoing calls.
- `ServiceClient({ target, baseUrl, issuer, fetch?, timeoutMs?, retries?, retryBaseMs? })` —
  internal calls over the Docker network: `request<T>(method, path, { body?, scopes?,
actingUserId?, signal?, idempotent? })` and `get`, `post`, `put`, `delete` add a fresh
  service token (audience = `target`), `x-request-id` and `traceparent`, parse JSON and turn
  problem responses into `ServiceCallError`. The path must stay on `baseUrl`: `//host/…`, a
  backslash or another origin throws before any token is made, and redirects are refused.
  Default timeout 10 s for the whole call including retries.
- Retries: GET, HEAD, OPTIONS, PUT and DELETE, and any request with `idempotent: true` (a POST
  whose body carries the id of what it creates), are retried `retries` times (default 2) after a
  network error or 502, 503, 504, with backoff 100 ms, 200 ms … ±50 % jitter. Any other POST, a
  4xx and a 500 are never retried.
- `GET /healthz` answers a `HealthReport` from `@hub/contracts`: `status` `ok`, `degraded` or
  `fail`, `service`, `version`, `checkedAt`, per-check results, and the counts `outbox`
  (`pending`, `oldestPendingAgeSeconds`) and `queue` (`queued`, `oldestQueuedAgeSeconds`). HTTP
  status 503 only for `fail`, which means a critical check failed; a slow or unreadable
  non-critical signal makes the report `degraded` with 200. No error details are returned; the
  reason goes to the log. Every check times out after 2 s. Not routed through Traefik.
- Built-in checks: `databaseHealthCheck(db)` (critical), `outboxHealthCheck(store, 300)`
  (degraded when the oldest unsent event is older than 300 s) and `queueHealthCheck(bus, 600)`
  (degraded when a ready event for this service has waited more than 600 s). `health` changes
  both limits; extra checks via `healthChecks`, `critical: false` for signals that must not take
  the service out of rotation. `runHealthChecks(checks, { service, version })` builds a report
  without HTTP.

## Logs (ADR 035)

`createLogger({ service, level?, destination? })` returns pino; every line carries `service`,
and inside a request or event handler also `requestId` and `traceId`, so a request can be
followed across services with `docker compose logs | grep <id>`. Authorization and cookie
headers, `x-hub-identity` and `set-cookie` are redacted, and so is any key named `password`,
`passphrase`, `token`, `accessToken`, `refreshToken`, `secret`, `privateJwk`, `authorization`,
`cookie` or `apiKey` at any depth (`censorSensitive`). A database error logged under `err` keeps
only `code`, `message`, `routine` and `severity`, because `detail`, `where` and the query values
can hold row data. For a data exception (SQLSTATE class 22) the quoted part of `message`, which is
the rejected value, is replaced with `[redacted]`.

The same rules apply to `cause` and `aggregateErrors` (five levels, cycles skipped): a network
error keeps only its code, nothing below the top level has a stack, and objects attached to an
error are not copied. In a plain string among the nested errors the quoted part is redacted.
`outbox.last_error` holds the same text. `PinoNestLogger` makes Nest's own logs JSON lines too.

## Database and migrations (ADR 033, 041)

- `Queryable` is anything that runs SQL (the pool or the client of an open transaction);
  `Database.transaction(fn)` hands out a `Queryable` bound to one transaction: write the domain
  change and `outbox.enqueue(tx, …)` through the same `tx`.
- `PgDatabase` — node-postgres pool whose connections use `search_path = <schema>, extensions`,
  so the service addresses its own tables unqualified and can use the pgvector type. It needs a
  `logger`: a lost connection (a Postgres restart) is one `warn` line with the error code, requests
  fail until the database is back, and the service keeps running.
  A connection attempt, or the wait for a free connection, is given up after
  `DATABASE_CONNECT_TIMEOUT_MS` (default 3000, also used by the pg-boss pool). Connection failures
  become `DatabaseUnavailableError`, answered with `503`, and are logged as a code and `connection
failed`, without host or stack. `/healthz` logs one line when it starts failing and one when it
  recovers; its requests are logged at `debug`.
  A query that is not answered within `DATABASE_QUERY_TIMEOUT_MS` (default 5000) fails the same
  way and its connection is discarded, so a frozen database cannot hold a request. If the query
  was a `COMMIT`, the change may still be applied: the `503` says so in `detail`, and the caller
  reads the record before retrying. `migrate()` has no query limit, and neither has the pg-boss
  pool, which runs its own schema migrations.
- Two roles per service (`records` today): `own_<service>` owns the schema and only the
  migration step connects with it; `svc_<service>` runs the service and may select, insert,
  update and delete rows, nothing else.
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
bossOptions?, subscriptions?, poolSize? })` implements it with pg-boss pub/sub: one job per
  subscribed queue `<consumer>/<eventType>` (`queueName`), the event id as job id. Failed
  deliveries are retried 10 times (5 s … 10 min), then go to `<consumer>/dead-letter`, kept 30
  days. The `pgboss` schema is created by `infrastructure/postgres` and owned by the bus role.
  `bossOptions` passes extra pg-boss settings, e.g. `{ schedule: true }` in the service that
  owns cron schedules. The connection pool is 4 per instance (`poolSize`, ADR 032). NATS
  JetStream can replace it behind the same interface.
- Subscriptions are static: `EVENT_SUBSCRIPTIONS` in `@hub/contracts` lists who receives what.
  `start()` applies the whole map, not only this service's part: it creates every consumer's
  queues and dead-letter queue and subscribes them, so an event published before its consumer
  ever ran is kept in that consumer's queue. A service can work only the queues the map gives
  it; `subscribe` refuses others. `queueSnapshot()` counts ready jobs in its own queues for
  `/healthz` (at most 10 000 per queue are counted).
- `EventConsumer.on(type, handler, { versions?, retryLimit?, concurrency? })` registers a
  handler; `onMatching('records.record.*', handler)` registers one handler for every type of the
  filter that the map gives this service. A handler for a type outside the map throws at
  registration; subscribed types without a handler are logged as a warning at start, because
  their queue keeps growing. Register in `onModuleInit` of a provider, the module subscribes
  them at bootstrap.
  For every delivery, in one transaction of the service database, it inserts
  `(consumer, event id)` into `processed_events`; if it was already there the delivery is a
  duplicate and is acknowledged, otherwise the handler runs with that `tx`. Versions the
  handler does not list (default `[1]`) are skipped, e.g. during a version transition. A
  handler that throws makes the bus retry. `consume(raw)` returns `'handled' | 'duplicate' |
'skipped'`.

## Background jobs

`JobScheduler`, injected as `JOBS` and implemented by `PgBossBus` and `InMemoryBus`, runs a
service's own work later or on a schedule. Every job lives in the service's queue
`<service>/job/<name>` (`jobQueueName`); names match `^[a-z][a-z0-9_.-]{0,63}$`, so a job can
never reach another service's queue.

```ts
@Injectable()
export class Reminders implements OnModuleInit {
  constructor(@Inject(JOBS) private readonly jobs: JobScheduler) {}

  async onModuleInit() {
    await this.jobs.work<{ reminderId: string }>('reminder.fire', (data) =>
      this.fire(data.reminderId),
    );
    await this.jobs.schedule('digest.daily', '0 7 * * *', {}, { tz: 'Europe/Berlin' });
  }

  plan(reminderId: string, at: Date) {
    return this.jobs.send(
      'reminder.fire',
      { reminderId },
      { startAfter: at, singletonKey: reminderId },
    );
  }
}
```

| Method                                                          | Meaning                                                                                                           |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `send(name, data, { startAfter?, singletonKey?, retryLimit? })` | Queue a job; returns its id. With `singletonKey` an already waiting job of that key is replaced and keeps its id. |
| `schedule(name, cron, data?, { tz?, key? })`                    | Store a cron schedule; it fires only in an instance whose bus has `bossOptions.schedule`.                         |
| `unschedule(name, key?)`                                        | Remove it.                                                                                                        |
| `work(name, handler, { concurrency? })`                         | Run `handler(data, { id })`; a throw retries 5 times (30 s … 1 h), then dead letter.                              |
| `cancel(name, id)`                                              | Cancel a waiting job.                                                                                             |
| `getQueueStats(name)`                                           | `queued`, `active`, `deferred`, `failed`.                                                                         |

## Testing (ADR 036)

`@hub/service-kit/testing`:

- `createTestKeys(services)` — key pairs plus the `trusted` map every service would get;
  `createTestConfig(service)` — a complete `ServiceConfig` whose URLs point nowhere;
- `forwardAuthHeaders(authPair, { userId, deviceId? })` — headers Traefik would add after
  ForwardAuth; `serviceAuthHeaders(callerPair, caller, target, scopes?)`;
- `InMemoryBus` — records published events and delivers them to subscribed handlers; also a
  `JobScheduler`: jobs without `startAfter` run at once if a worker exists, `runPendingJobs()`
  runs the delayed ones, `jobs` and `schedules` can be inspected;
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
