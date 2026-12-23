# @hub/contracts

zod schemas and constants shared by every service and client (ADR 017, 029, 030, 031).
Isomorphic: no Node-only APIs (Web Crypto for random ids), so the Tauri WebView can use it.
After merge, changes go through the COO; incompatible changes get a new version.

## Identifiers and names

- `V1_SERVICES` — services of the first version (`auth`, `ai`, `records`, `notifications`);
  `PLANNED_SERVICES` — later phases. A service name (`ServiceNameSchema`) is lowercase letters
  and digits with single hyphens; it doubles as the Postgres schema name.
- Global id (`GlobalIdSchema`, `formatGlobalId`, `parseGlobalId`): `service:type:id`, for
  example `records:goal:45`.
- `newUuidV7()` — time-ordered UUID v7 for event and request ids.
- Event subject (`SubjectSchema`, `parseSubject`): `<service>.<entity>.<action>`, lowercase
  snake_case, action in the past tense (`records.record.created`). `subjectMatches(filter,
subject)`: `*` matches exactly one segment.

## Events

- `EventEnvelopeSchema`: `id`, `type`, `version`, `source`, `occurredAt`, `traceparent`, `data`.
  `data` carries ids and changed field names only, never content, secrets or vault data.
- `defineEvent(type, version, strictObjectSchema, description)` declares one version; the
  publishing service is the subject's first segment. Data schemas are strict objects, so an
  undeclared field (for example a secret) makes `createEvent` throw instead of leaking.
- `EVENT_DEFINITIONS` lists every known version; a new version is added next to the old one.
  `EVENT_TYPES`, `getEventDefinition(type, version?)` (latest by default).
- `createEvent(type, data, { source?, traceparent?, version?, occurredAt?, id? })` builds a
  validated envelope; `source` must match the subject prefix; with `traceparent` the event
  gets a child span of it.
- `parseEvent(raw)` validates the envelope and data against the registry and returns the
  discriminated union `HubEvent`; `parseEnvelope(raw)` validates only the envelope, for events
  this build does not know.
- v1 events: `auth.login.succeeded`, `auth.login.failed` (`userId` absent when the attempt
  could not be tied to the user; methods include `pairing_code`), `auth.device.registered`,
  `auth.device.revoked`, `records.record.created|updated|
deleted`, `records.link.changed`, `ai.memory.updated` (`supersedes`: facts are replaced, not
  deleted silently), `ai.action.executed`, `ai.digest.ready`,
  `notifications.notification.delivered`, `notifications.reminder.fired`. The document calls
  the last two `notification.delivered` and `reminder.fired`; here they follow the subject
  rule with the service prefix (ADR 030).

- The envelope's `source` must be the service named by the first segment of `type`:
  `envelopeSchemaFor` pins it, so `parseEvent` refuses an event that one service queued in the
  name of another (threat model in ADR 032).

## Subscriptions (ADR 032)

`EVENT_SUBSCRIPTIONS` is the static map consumer → subject filters. Every service applies the
whole map when its bus starts, so a queue exists for every consumer before the first event is
published, even if that consumer has never run.

| Consumer        | Filters                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth`          | none                                                                                                                                                                           |
| `records`       | `*.*.deleted`, `ai.memory.updated` (links to deleted objects and facts become broken)                                                                                          |
| `ai`            | `records.record.*`                                                                                                                                                             |
| `notifications` | `records.record.*`, `records.link.changed`, `ai.digest.ready`, `ai.action.executed`, `ai.memory.updated`, `auth.login.failed`, `auth.device.registered`, `auth.device.revoked` |

`eventTypesMatching(filter)` expands a filter over the known events,
`subscribedEventTypes(consumer)` gives the event types of one consumer without its own events,
`allEventSubscriptions()` every pair. A new subscription is a change of this map, agreed with
the COO.

## Data classes and scopes

- `DataClassSchema`: `ordinary`, `personal`, `finance`, `health`. It decides what may reach logs,
  push messages and cloud models.
- `SCOPES`: known service-token scopes, `records:read|write|delete`, the AI tool scopes
  `records:tool.create_record|update_record|delete_record|create_link|undo` and
  `notifications:write`. `KNOWN_SCOPES` lists them all.

## Health

`HealthReportSchema` is the body of `GET /healthz` of every service: `status` (`ok`, `degraded`,
`fail`), `service`, `version`, `checkedAt`, `checks` (name → status), and the category B signals
`outbox: { pending, oldestPendingAgeSeconds }` and `queue: { queued, oldestQueuedAgeSeconds }`.
`healthHttpStatus(status)`: 503 for `fail`, otherwise 200.

## REST schemas

`src/api/<service>/` (`@hub/contracts/api/auth`, `…/ai`, `…/records`, `…/notifications`) holds
the request and response schemas of each service, a type for each, and its routes as plain
`{ method, path }` constants. M1 (#3): auth signs in the one owner by TOTP (no user name; the
refresh token travels only in the `HttpOnly; Secure; SameSite=Strict` cookie); records serves
`note` with the global id as `{id}`, newest-first lists with an opaque cursor, and `PATCH` with
`baseRevision` (409 when stale); ai answers `{ reply, recordId }`, `recordId` `null` when nothing
was saved. `generateApiDocument(version)` (`@hub/contracts/openapi`) builds their OpenAPI 3.1
document from `API_ROUTE_CONFIGS`.

## HTTP

- `API_VERSION` (`v1`), `apiPath('/records')` → `/v1/records`; a breaking change means a new
  version in the path. `SERVICE_PORT` (3000) inside the Docker network.
- `PATHS.forwardAuthVerify` (`/v1/auth/verify`, called by Traefik for every external request)
  and `PATHS.healthz` (`/healthz`, unversioned, not routed through Traefik).
- `SERVICE_ROUTE_PREFIXES` — public path prefixes Traefik routes to each service.
- `HEADERS` (lowercase, as Node exposes them): `x-request-id`, `traceparent`, `authorization`,
  `x-hub-user-id`, `x-hub-device-id`, `x-hub-identity`, `idempotency-key`
  (`IDEMPOTENCY_KEY_PATTERN`: 8–128 characters of `[A-Za-z0-9._:-]`). The last three are set by Traefik from
  the ForwardAuth response (`FORWARD_AUTH_RESPONSE_HEADERS`); `x-hub-identity` is the signed
  assertion that proves the other two came through ForwardAuth.
- `REQUEST_ID_PATTERN` — accepted incoming request ids; anything else is replaced.
- `ForwardAuthHeadersSchema` — headers a service receives on an external request.
- Trace Context: `newTraceparent()` (random ids, sampled), `childTraceparent(parent)` (same
  trace, new span) for outgoing calls and events.

## Errors (RFC 9457)

- `PROBLEM_CONTENT_TYPE` = `application/problem+json`.
- `PROBLEM_TYPES`: `urn:hub:problem:validation-error|unauthenticated|forbidden|not-found|
conflict|rate-limited|…`; generic HTTP errors use `about:blank`.
- `ProblemDetailsSchema` (extension members allowed), `problem(status, init)` (title defaults
  to the status phrase), `fieldErrorsFromZod(error)` for 400 responses with JSON Pointers
  (`toJsonPointer`).

## Tokens (ADR 031)

Two kinds of short-lived EdDSA (Ed25519) JWTs:

- identity assertion from auth in `x-hub-identity` (`IdentityAssertionClaimsSchema`):
  `iss=auth`, `aud=hub`, `sub` = user, `did` = device when signed in with a device token,
  TTL `IDENTITY_ASSERTION_TTL_SECONDS` (60);
- service token for internal calls (`ServiceTokenClaimsSchema`): `iss=sub=<service>`,
  `aud=<target>`, space-separated `scope` (`SCOPE_PATTERN`: `<service>:<permission>`, for
  example `records:write` or `records:tool.create_record`), optional `act.sub` — the user on
  whose behalf the call is made (an AI tool call), TTL `SERVICE_TOKEN_TTL_SECONDS` (60).

Clock tolerance: `TOKEN_CLOCK_TOLERANCE_SECONDS` (5).

## OpenAPI (`@hub/contracts/openapi`, server side only)

```ts
const registry = createApiRegistry();
registry.registerPath({ method: 'get', path: apiPath('/records/{id}'),
  security: [{ [SECURITY_SCHEMES.gateway]: [] }, { [SECURITY_SCHEMES.service]: [] }],
  responses: { 200: { … }, ...problemResponses(401, 403, 404) } });
const document = generateOpenApiDocument(registry, { service: 'records', version });
```

- Importing this entry point calls `extendZodWithOpenApi`, which adds `.openapi()` only to
  schemas created afterwards (zod 4 does not patch existing instances). Schemas in this
  package name themselves with zod's own `.meta({ id })`, which the generator reads without
  the extension, so clients never load it.
- `SECURITY_SCHEMES.gateway` — external request authenticated by ForwardAuth;
  `SECURITY_SCHEMES.service` — internal call with a service JWT.
- Schemas named with `.meta({ id })` (such as `ProblemDetails`) become components when a route
  uses them. `problemResponses(...)` gives `application/problem+json` responses.
- `generateOpenApiDocument` produces OpenAPI 3.1 and refuses unversioned paths except
  `/healthz`. `registerEventSchemas(registry)` adds every event envelope as a component, for an
  event catalogue.
