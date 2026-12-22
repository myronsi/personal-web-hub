# Infrastructure

One VPS, Docker Compose, reachable only through Tailscale (ADR 004, 037).

```sh
cp .env.example .env
docker compose --env-file .env -f infrastructure/compose.yaml --profile core config
docker compose --env-file .env -f infrastructure/compose.yaml --profile core up -d
```

`.env` lives in the repository root and is never committed. Generate passwords with
`openssl rand -hex 32` (hex keeps them safe inside connection URLs).

## Profiles

| Profile    | Containers                                                            |
| ---------- | --------------------------------------------------------------------- |
| `core`     | `traefik`, `socket-proxy`, `postgres` (with pgvector), `llm`          |
| `services` | the NestJS services; each lane adds its block, see "Adding a service" |

## Variables

| Variable                           | Used by  | Meaning                                                                                                                                            |
| ---------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HUB_BIND_ADDRESS`                 | traefik  | Address the only published port binds to: the VPS Tailscale address, or `127.0.0.1` (default). Never `0.0.0.0`: Docker publishes ports around ufw. |
| `HUB_HTTP_PORT`                    | traefik  | Host port, default `8080`.                                                                                                                         |
| `POSTGRES_DB`                      | postgres | Database name, default `hub`.                                                                                                                      |
| `POSTGRES_PASSWORD`                | postgres | Password of the admin role `hub_admin`; services never use it.                                                                                     |
| `HUB_BUS_DB_PASSWORD`              | postgres | Role `hub_bus`, owner of the shared pg-boss schema.                                                                                                |
| `<SERVICE>_DB_PASSWORD`            | postgres | Role `svc_<service>` for `auth`, `ai`, `records`, `notifications`.                                                                                 |
| `LLAMA_CPP_IMAGE`                  | llm      | llama.cpp server image; pin a digest once the model is chosen (`llm/README.md`).                                                                   |
| `LLM_MODELS_DIR`, `LLM_MODEL_FILE` | llm      | Directory with GGUF weights (default `infrastructure/llm/models/`) and the file name.                                                              |
| `LLM_CONTEXT_SIZE`, `LLM_THREADS`  | llm      | Defaults `4096` and `3`.                                                                                                                           |
| `LLM_MEMORY_LIMIT`                 | llm      | Default `3500m`.                                                                                                                                   |

Compose uses `${VAR:-default}` and never `${VAR:?}`, so `config` works without `.env`; empty
passwords are refused by Postgres and by the init script instead.

## Containers

- **Every container**: `restart: unless-stopped`, `no-new-privileges`, json-file logs rotated
  at 3 × 50 MB, a memory limit.
- **traefik** (`traefik/`): the only published port. `traefik.yml` is the static
  configuration:
  - entry point `web` on `:8000`; `writeTimeout: 0s` because SSE streams
    (`/v1/notifications/stream`, `/v1/ai/chat`) hold the response open; TLS with Tailscale
    certificates can be added on this entry point later;
  - entry point `ping` on `:8082` for the container health check;
  - routes come from container labels through `socket-proxy`, middlewares from `dynamic/`;
  - JSON access log with all headers dropped, so tokens and cookies never reach the log; the
    status codes of ForwardAuth refusals feed the security signals.
- **socket-proxy**: Traefik reads labels through it; it allows only read-only container,
  network and event queries. The Docker socket itself is never mounted into Traefik.
- **postgres** (`postgres/`): no published port. `postgresql.conf` sizes it for the 8 GB VPS
  shared with the local model (≈ 1 GB for Postgres), logs to stderr, logs no statements, and
  logs no bind parameters of slow queries, because they may hold personal data. The init
  script and roles are described in `postgres/README.md`.
- **llm** (`llm/`): llama.cpp server, OpenAI-compatible API at `http://llm:8080/v1` on
  `backend`. Without a model file it stops after three restarts and the rest keeps running.

## Networks

| Network   | Internal | Members                                  |
| --------- | -------- | ---------------------------------------- |
| `public`  | no       | Traefik only: carries the published port |
| `edge`    | yes      | Traefik and the services                 |
| `backend` | yes      | services, Postgres, the local model      |
| `socket`  | yes      | Traefik and the socket proxy             |

Internal networks have no route to the Internet. A service that must reach it (ai for cloud
models, notifications for FCM and SMTP) also joins an `egress` network, added with that
service.

## Traefik middlewares (`traefik/dynamic/middlewares.yml`)

Routers reference them as `<name>@file`.

| Middleware             | What it does                                                                                                                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hub-strip-identity`   | Empties `X-Hub-User-Id`, `X-Hub-Device-Id`, `X-Hub-Identity` from the client request. ForwardAuth replaces them anyway; this is defence in depth.                                                                                                                                  |
| `hub-forward-auth`     | Sends `Authorization`, `Cookie`, `X-Request-Id`, `Traceparent` to `http://auth:3000/v1/auth/verify`. On 2xx copies the three identity headers into the forwarded request (`FORWARD_AUTH_RESPONSE_HEADERS` in `@hub/contracts`); otherwise returns the auth response to the client. |
| `hub-rate-limit`       | 50 requests/s per client address (the device's Tailscale address), burst 100.                                                                                                                                                                                                      |
| `hub-auth-rate-limit`  | 10 requests/min, burst 5, for sign-in and pairing; auth itself also locks after 5 failures in 15 minutes.                                                                                                                                                                          |
| `hub-body-limit`       | 10 MiB request bodies.                                                                                                                                                                                                                                                             |
| `hub-security-headers` | `frameDeny`, `nosniff`, `no-referrer`, removes `Server` and `X-Powered-By`.                                                                                                                                                                                                        |
| `hub-secure`           | Chain for every protected route: strip identity → rate limit → security headers → ForwardAuth.                                                                                                                                                                                     |
| `hub-public`           | Chain for routes that work before sign-in (auth login and pairing only): strip identity → auth rate limit → body limit → security headers.                                                                                                                                         |

## Adding a service

A service block goes into `compose.yaml` together with the service's Dockerfile, so the
file only ever holds configuration that runs. Shared settings for all NestJS services can
live in an `x-service` anchor next to `x-hardening`:

```yaml
x-service: &service
  <<: *hardening
  profiles: [services]
  read_only: true
  tmpfs:
    - /tmp:size=16m
  cap_drop: [ALL]
  user: '1000:1000'
  mem_limit: 256m
  depends_on:
    postgres:
      condition: service_healthy
  healthcheck:
    test:
      [
        'CMD',
        'node',
        '-e',
        "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))",
      ]
    interval: 30s
    timeout: 5s
    retries: 3
    start_period: 30s

x-service-env: &service-env
  NODE_ENV: production
  PORT: '3000'
  LOG_LEVEL: ${LOG_LEVEL:-info}
  BUS_DATABASE_URL: postgres://hub_bus:${HUB_BUS_DB_PASSWORD:-}@postgres:5432/${POSTGRES_DB:-hub}
  HUB_TRUSTED_JWKS: ${HUB_TRUSTED_JWKS:-}
```

A service then needs only its own lines:

```yaml
records:
  <<: *service
  build:
    context: ..
    dockerfile: services/records/Dockerfile
  environment:
    <<: *service-env
    SERVICE_NAME: records
    DATABASE_URL: postgres://svc_records:${RECORDS_DB_PASSWORD:-}@postgres:5432/${POSTGRES_DB:-hub}
    SERVICE_JWT_PRIVATE_JWK: ${RECORDS_JWT_PRIVATE_JWK:-}
  networks: [edge, backend]
  labels:
    traefik.enable: 'true'
    traefik.docker.network: personal-web-hub_edge
    traefik.http.services.records.loadbalancer.server.port: '3000'
    traefik.http.routers.records.rule: PathPrefix(`/v1/records`) || PathPrefix(`/v1/links`) || PathPrefix(`/v1/search`)
    traefik.http.routers.records.entrypoints: web
    traefik.http.routers.records.middlewares: hub-secure@file
    traefik.http.routers.records.service: records
```

Route prefixes of every service are in `SERVICE_ROUTE_PREFIXES` (`@hub/contracts`). Notes per
service:

- **auth** needs two routers: `auth-public` for `PathPrefix(/v1/auth/login) ||
PathPrefix(/v1/auth/pair)` with `hub-public@file`, and `auth` for `PathPrefix(/v1/auth) &&
!Path(/v1/auth/verify)` with `hub-secure@file`. `/v1/auth/verify` is called by Traefik over
  `edge` and is never routed from outside.
- **ai** gets `mem_limit: 384m`, `LLM_BASE_URL: http://llm:8080`, `OPENAI_API_KEY` and
  `ANTHROPIC_API_KEY` (empty means local models only), and the `egress` network.
- **notifications** gets the `egress` network (FCM push, Emergency e-mail over SMTP). Its SSE
  stream works through `hub-secure` because that chain does not buffer responses.

Variables the service blocks add to `.env` (and to `.env.example`, empty):

| Variable                              | Meaning                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `<SERVICE>_JWT_PRIVATE_JWK`           | The service's Ed25519 private key, one line of JSON, from `pnpm --filter @hub/service-kit keygen <service>`. |
| `HUB_TRUSTED_JWKS`                    | Public keys of all services: `{"auth":{…},"ai":{…},"records":{…},"notifications":{…}}`.                      |
| `LOG_LEVEL`                           | Default `info`.                                                                                              |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | ai only.                                                                                                     |

The network `egress` is declared as `egress: {}` (not internal) when the first service that
needs it is added.

## Running one service outside Docker

For development a service reads the same variables as in its compose block: `SERVICE_NAME`,
`DATABASE_URL`, `BUS_DATABASE_URL`, `SERVICE_JWT_PRIVATE_JWK`, `HUB_TRUSTED_JWKS`, optionally
`PORT`, `HOST`, `LOG_LEVEL`, `DATABASE_SCHEMA`, `BUS_SCHEMA` (see `packages/service-kit/README.md`).
Postgres publishes no port, so point it at a local Postgres prepared with
`postgres/init/10-hub-schemas.sh`, or use the PGlite test helpers instead.
