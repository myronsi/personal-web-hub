# Postgres + pgvector

- Image: `pgvector/pgvector` (official Postgres with the pgvector extension), version pinned in
  `compose.yaml`. Postgres 18 images keep data under `/var/lib/postgresql`, which is the volume.
- `init/10-hub-schemas.sh` runs once when the data directory is created:
  - revokes default rights on the database and the `public` schema;
  - creates `extensions` with `vector`;
  - creates role `hub_bus` that owns schema `pgboss` (the pg-boss queues shared by services);
  - for each service in `HUB_SERVICES` (default `auth ai records notifications`) creates role
    `svc_<service>` that owns schema `<service>` and may use `extensions`, nothing else.
- Passwords come from `infrastructure/.env` (`*_DB_PASSWORD`, `HUB_BUS_DB_PASSWORD`).
- No port is published: services reach Postgres as `postgres:5432` on the internal network.
- Service migrations run at container start with the service's own role (see
  `packages/service-kit`), so they physically cannot touch another schema.

Adding a service to an existing database:

```sh
docker compose -f infrastructure/compose.yaml exec -e HUB_SERVICES=calendar \
  -e CALENDAR_DB_PASSWORD=... postgres /docker-entrypoint-initdb.d/10-hub-schemas.sh
```
