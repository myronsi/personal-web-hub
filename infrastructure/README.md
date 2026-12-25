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
| `core`     | `traefik`, `socket-proxy`, `postgres` (with pgvector)                 |
| `llm`      | `llm`, the local model; only with a model file in `LLM_MODELS_DIR`    |
| `services` | the NestJS services; each lane adds its block, see "Adding a service" |

Without a model file llama.cpp exits after three restarts, so a start that waits for health
checks (`up --wait`) would fail. That is why `llm` has its own profile and is started only
where a model is in place.

## Variables

| Variable                           | Used by  | Meaning                                                                                                                                                                           |
| ---------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HUB_BIND_ADDRESS`                 | traefik  | Address the only published port binds to: the VPS Tailscale address, or `127.0.0.1` (default). Never `0.0.0.0`: Docker publishes ports around ufw.                                |
| `HUB_CORS_ORIGINS`                 | traefik  | Comma-separated origins allowed to call the API from a browser or WebView, without spaces, e.g. `tauri://localhost,http://tauri.localhost`. Empty allows none; `*` is never used. |
| `HUB_HTTP_PORT`                    | traefik  | Host port, default `8080`.                                                                                                                                                        |
| `POSTGRES_DB`                      | postgres | Database name, default `hub`.                                                                                                                                                     |
| `POSTGRES_PASSWORD`                | postgres | Password of the admin role `hub_admin`; services never use it.                                                                                                                    |
| `HUB_BUS_DB_PASSWORD`              | postgres | Role `hub_bus`, owner of the shared pg-boss schema.                                                                                                                               |
| `<SERVICE>_DB_PASSWORD`            | postgres | Role `svc_<service>` for `auth`, `ai`, `records`, `notifications`.                                                                                                                |
| `RECORDS_OWNER_DB_PASSWORD`        | postgres | Role `own_records`, owner of the `records` schema (ADR 041).                                                                                                                      |
| `AUTH_OWNER_DB_PASSWORD`           | postgres | Role `own_auth`, owner of the `auth` schema (ADR 041).                                                                                                                            |
| `LLAMA_CPP_IMAGE`                  | llm      | llama.cpp server image; default: build `server-b13681` pinned by digest (`llm/README.md`).                                                                                        |
| `LLM_MODELS_DIR`, `LLM_MODEL_FILE` | llm      | Directory with GGUF weights (default `infrastructure/llm/models/`) and the file name.                                                                                             |
| `LLM_CONTEXT_SIZE`, `LLM_THREADS`  | llm      | Defaults `4096` and `3`.                                                                                                                                                          |
| `HUB_IMAGE_TAG`                    | services | Tag of the service images, default `dev` for local builds; the images of `main` are tagged with the full commit SHA.                                                              |
| `LLM_MEMORY_LIMIT`                 | llm      | Default `3500m`.                                                                                                                                                                  |

Compose uses `${VAR:-default}` and never `${VAR:?}`, so `config` works without `.env`; empty
passwords are refused by Postgres and by the init script instead.

## Containers

- **Every container**: `restart: unless-stopped`, `no-new-privileges`, json-file logs rotated
  at 3 × 50 MB, a memory limit.
- **records-migrate**: runs `node dist/migrate.js` from the `records` image as the schema owner
  and exits; `restart: 'no'`, 96 MB (measured peak 48 MiB), no health check, network `backend` only. `records` starts
  only after it succeeded; if it fails, `up` fails (ADR 041).
- **traefik** (`traefik/`): the only published port, read-only file system with a 64 MiB
  tmpfs on `/tmp` for request and response bodies over 1 MiB that `hub-body-limit` buffers
  to disk; `mem_limit: 192m` includes that tmpfs. `traefik.yml` is the static
  configuration:
  - entry point `web` on `:8000`; `writeTimeout: 0s` because SSE streams
    (`/v1/notifications/stream`, `/v1/ai/chat`) hold the response open. Plain HTTP inside
    Tailscale for now; TLS with Tailscale certificates and a `websecure` entry point come in
    M3, before the Android app (ADR 039); `aliasHeadersStrategy: delete` drops header aliases
    such as `X_Hub_User_Id` before any middleware runs (ADR 031);
  - entry point `ping` on `:8082` for the container health check, with the same
    `aliasHeadersStrategy` as every entry point;
  - routes come from container labels through `socket-proxy`, middlewares from `dynamic/`;
  - JSON access log with only time, duration, router, service, method, protocol and status
    codes. Headers and the request path are dropped: tokens and cookies never reach the log,
    and neither do query strings such as `/v1/search?q=…` (ADR 035). The status codes of
    ForwardAuth refusals feed the security signals.
- **socket-proxy**: Traefik reads labels through it; it allows only read-only container,
  network and event queries. The Docker socket itself is never mounted into Traefik.
- **postgres** (`postgres/`): no published port. `postgresql.conf` sizes it for the 8 GB VPS
  shared with the local model (≈ 1 GB for Postgres), allows 160 connections (role limits: 60
  for `hub_bus`, 20 per service, plus reserve), logs to stderr, logs no statements, and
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

Routers reference them as `<name>@file`. The file is a Traefik template: `hub-cors` reads
`HUB_CORS_ORIGINS` with `{{ env "HUB_CORS_ORIGINS" | splitList "," | toJson }}`, so Prettier
skips it. `test/traefik-gateway.test.ts` in `packages/service-kit` reads this file and runs
requests through the chains exactly as Traefik forwards them.

**A service never sees a client token.** The client sends `Authorization: Bearer <access JWT>`
(and the refresh cookie) to Traefik; ForwardAuth hands them to auth, and
`hub-strip-credentials` removes both before the request reaches the service. The service only
gets the three identity headers. A service that receives a token and identity headers together
answers 401 (ADR 031).

| Middleware              | What it does                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `hub-strip-identity`    | Empties `X-Hub-User-Id`, `X-Hub-Device-Id`, `X-Hub-Identity` from the client request. ForwardAuth replaces them anyway; this is defence in depth.                                                                                                                                                                                                                              |
| `hub-strip-credentials` | Removes `Authorization` and `Cookie` after ForwardAuth, as the last step of the protected chains. Public routes keep the cookie: auth needs it for sign-in and refresh.                                                                                                                                                                                                        |
| `hub-cors`              | CORS for the origins in `HUB_CORS_ORIGINS`: methods `GET POST PUT PATCH DELETE OPTIONS`; request headers `Authorization`, `Content-Type`, `If-Match`, `Last-Event-ID`, `Traceparent`, `X-Request-Id`; exposes `ETag`, `Location`, `Retry-After`, `X-Request-Id`; credentials allowed; preflight cached 10 minutes. It comes before ForwardAuth, so a preflight needs no token. |
| `hub-forward-auth`      | Sends `Authorization`, `Cookie`, `X-Request-Id`, `Traceparent` to `http://auth:3000/v1/auth/verify`. On 2xx copies the three identity headers into the forwarded request (`FORWARD_AUTH_RESPONSE_HEADERS` in `@hub/contracts`); otherwise returns the auth response to the client.                                                                                             |
| `hub-rate-limit`        | 50 requests/s per client address (the device's Tailscale address), burst 100.                                                                                                                                                                                                                                                                                                  |
| `hub-auth-rate-limit`   | 10 requests/min, burst 5, for sign-in (TOTP enrol and confirm, login, refresh); auth itself also locks after 5 failures in 15 minutes.                                                                                                                                                                                                                                         |
| `hub-body-limit`        | 10 MiB request bodies; buffers bodies, over 1 MiB in `/tmp`.                                                                                                                                                                                                                                                                                                                   |
| `hub-security-headers`  | `frameDeny`, `nosniff`, `no-referrer`, removes `Server` and `X-Powered-By`.                                                                                                                                                                                                                                                                                                    |
| `hub-secure`            | Chain for every protected route: strip identity → rate limit → CORS → security headers → ForwardAuth → body limit → strip credentials. Bodies are buffered only after the token is checked.                                                                                                                                                                                    |
| `hub-secure-stream`     | Like `hub-secure` without the body limit, for SSE routes: the buffering middleware would hold the whole response.                                                                                                                                                                                                                                                              |
| `hub-public`            | Chain for routes that work before sign-in (auth TOTP enrol and confirm, login and refresh only): strip identity → auth rate limit → CORS → body limit → security headers.                                                                                                                                                                                                      |

## Adding a service

A service block goes into `compose.yaml` together with the service's Dockerfile, so the
file only ever holds configuration that runs. The `x-service` anchor holds the settings every
NestJS service shares (profile `services`, read-only root filesystem, `/tmp` as tmpfs, no
capabilities, user `1000:1000`, 256 MB, Postgres healthy first, `/healthz` health check) and
`x-service-env` the shared environment. The `records` block is the example to copy: build
context `..` with `services/<service>/Dockerfile`, the image
`ghcr.io/myronsi/hub-<service>:${HUB_IMAGE_TAG:-dev}` and the build label
`org.opencontainers.image.source`, its own `SERVICE_NAME`, `DATABASE_URL` and
`SERVICE_JWT_PRIVATE_JWK`, the networks `edge` and `backend`, and the Traefik labels of its
router with `hub-secure@file`. `services/records/Dockerfile` builds in two stages with
`pnpm deploy --prod`; the root `.dockerignore` keeps `.env` files, `.git` and `node_modules`
out of every build context.

Each service takes its two database connections as whole connection strings. They are secrets:
`.env` holds them, and neither `compose.yaml` nor this file spells one out. Build each from
these settings:

| Setting  | `BUS_DATABASE_URL`    | `<SERVICE>_DATABASE_URL` | `<SERVICE>_OWNER_DATABASE_URL` |
| -------- | --------------------- | ------------------------ | ------------------------------ |
| Host     | `postgres`            | `postgres`               | `postgres`                     |
| Port     | `5432`                | `5432`                   | `5432`                         |
| Database | `POSTGRES_DB`         | `POSTGRES_DB`            | `POSTGRES_DB`                  |
| Role     | `hub_bus`             | `svc_<service>`          | `own_<service>`                |
| Password | `HUB_BUS_DB_PASSWORD` | `<SERVICE>_DB_PASSWORD`  | `<SERVICE>_OWNER_DB_PASSWORD`  |

The owner connection goes only to the `<service>-migrate` container, never to the service.
Today `records` has one (`RECORDS_OWNER_DATABASE_URL`).

Route prefixes of every service are in `SERVICE_ROUTE_PREFIXES` (`@hub/contracts`). Notes per
service:

- **auth** has one router, `auth-public`, for exactly `/v1/auth/totp/enrol`,
  `/v1/auth/totp/confirm`, `/v1/auth/login` and `/v1/auth/refresh` with `hub-public@file`:
  all four work without an access token (refresh with the cookie when the access token has
  expired), and `hub-auth-rate-limit` slows down code guessing. Any other `/v1/auth` path
  answers 404 at Traefik. `/v1/auth/verify` is called by Traefik over `edge` and is never
  routed from outside. A route that needs a token gets a second router with `hub-secure@file`.
  Like records, auth is an owner service: `auth-migrate` runs its migrations as `own_auth`
  before `auth` starts.
- **ai** gets `mem_limit: 384m`, `LLM_BASE_URL: http://llm:8080`, `OPENAI_API_KEY` and
  `ANTHROPIC_API_KEY` (empty means local models only), and the `egress` network. The SSE path
  of the chat (Lane 3 names it) gets its own router with `hub-secure-stream@file`.
- **notifications** gets the `egress` network (FCM push, Emergency e-mail over SMTP). Its SSE
  stream `Path(/v1/notifications/stream)` gets its own router with `hub-secure-stream@file`
  and a higher `priority`, so the buffering body limit never holds the stream.

Variables the service blocks add to `.env` (and to `.env.example`, empty):

| Variable                              | Meaning                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `BUS_DATABASE_URL`                    | Connection string of the role `hub_bus`, shared by all services (see the settings above).                    |
| `<SERVICE>_DATABASE_URL`              | Connection string of the role `svc_<service>`.                                                               |
| `<SERVICE>_OWNER_DATABASE_URL`        | Connection string of the role `own_<service>`, for the migration step only.                                  |
| `AUTH_TOTP_KEY`                       | auth only: 32 random bytes as base64url without padding, the key that encrypts TOTP secrets.                 |
| `<SERVICE>_JWT_PRIVATE_JWK`           | The service's Ed25519 private key, one line of JSON, from `pnpm --filter @hub/service-kit keygen <service>`. |
| `HUB_TRUSTED_JWKS`                    | Public keys of all services: `{"auth":{…},"ai":{…},"records":{…},"notifications":{…}}`.                      |
| `LOG_LEVEL`                           | Default `info`.                                                                                              |
| `DATABASE_CONNECT_TIMEOUT_MS`         | How long a service waits for a database connection; default `3000`.                                          |
| `DATABASE_QUERY_TIMEOUT_MS`           | How long a service waits for one query; default `5000`.                                                      |
| `HUB_VERSION`                         | Reported by `/healthz` as `SERVICE_VERSION`; default `dev`.                                                  |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | ai only.                                                                                                     |

The network `egress` is declared as `egress: {}` (not internal) when the first service that
needs it is added.

## Images

CI builds every service that has a `build:` block with `docker buildx bake`, run in
`infrastructure/` with `--allow=fs.read=..`, because bake resolves the build context against
its working directory and not against `compose.yaml`. On pull requests the job `image build`
only builds. On `main`, after every other job has passed, the job `images` pushes
`ghcr.io/myronsi/hub-<service>:<full commit SHA>` with the job's own `GITHUB_TOKEN`; it is the
only job with `packages: write`. The server never builds: it pulls these images, see `deploy/README.md` (ADR 040).

A tag proves nothing: any job of this repository that declares `packages: write` can push over
`hub-records:<sha>`. So `images` also signs each pushed digest with cosign keyless (Sigstore).
The signature lies next to the image in GHCR and names the job's identity,
`https://github.com/myronsi/personal-web-hub/.github/workflows/ci.yml@refs/heads/main`. The
server checks it without a token and pulls by digest (#22):

```sh
cosign verify ghcr.io/myronsi/hub-records@sha256:<digest> \
  --certificate-identity https://github.com/myronsi/personal-web-hub/.github/workflows/ci.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Third-party images are pinned by digest (ADR 037). The digest is the image index digest from
the registry (`docker buildx imagetools inspect <image>`), the same one `docker compose pull`
records. An update changes tag and digest in one commit.

### Checking that a new image is public (the owner, once per image)

The server pulls without a token, so every package must be readable anonymously. GitHub's pages
disagree on the visibility of a new package; in practice `hub-records` was public right after its
first push from this public repository. So after the first `images` run of a new service, check
first, without signing in:

```sh
docker logout ghcr.io && docker pull ghcr.io/myronsi/hub-<service>:<sha>
```

Only if that pull is refused, switch the package to public by hand. This cannot be undone.

1. github.com → your profile → **Packages** → the package, for example `hub-records`.
2. **Package settings** (right-hand side).
3. **Danger Zone** → **Change visibility** → **Public**.
4. Type the package name and click **I understand the consequences, change package
   visibility**.
5. Run the anonymous `docker pull` again.

### Limits checked in CI

`deploy/check-compose.py` reads `docker compose config --format json` with every profile and
fails when the memory limits of all services add up to 6 GiB or more, when a service has no
memory limit, when a port is published on every address (empty host IP, `0.0.0.0`, `::`) or on
80 or 443 (the public sites on the server), when the project is not `personal-web-hub`
(Traefik's labels name the network `personal-web-hub_edge`), or when a service other than a
`-migrate` step gets a connection string of an owner role `own_<service>` in its environment
(ADR 041; on the server this also catches a wrong value in `.env`). It prints numbers and names only,
never the configuration, which holds secrets. `deploy/test/check-compose.sh` runs it in the
integration job against the real file and against wrong values.

## Running one service outside Docker

For development a service reads the same variables as in its compose block: `SERVICE_NAME`,
`DATABASE_URL`, `BUS_DATABASE_URL`, `SERVICE_JWT_PRIVATE_JWK`, `HUB_TRUSTED_JWKS`, optionally
`PORT`, `HOST`, `LOG_LEVEL`, `DATABASE_SCHEMA`, `BUS_SCHEMA` (see `packages/service-kit/README.md`).
Run `migrate.js` first, with the owner connection as `DATABASE_URL`.
Postgres publishes no port, so point it at a local Postgres prepared with
`postgres/init/10-hub-schemas.sh`, or use the PGlite test helpers instead.
