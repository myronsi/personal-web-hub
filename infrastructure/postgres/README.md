# Postgres + pgvector

- Image: `pgvector/pgvector` (official Postgres with the pgvector extension), version pinned in
  `compose.yaml`. Postgres 18 images keep data under `/var/lib/postgresql`, which is the volume.
- `init/10-hub-schemas.sh` runs once when the data directory is created:
  - revokes default rights on the database and the `public` schema, so only roles granted
    explicitly may connect or create objects;
  - creates `extensions` with `vector`;
  - creates role `hub_bus` that owns schema `pgboss` (the pg-boss queues shared by services;
    jobs only, no domain data), connection limit 60 (4 per service instance, ADR 032);
  - for each service in `HUB_SERVICES` (default `auth ai records notifications`) creates role
    `svc_<service>` for schema `<service>` that may use `extensions`; connection limit 20,
    `search_path = <service>, extensions`;
  - for a service in `HUB_OWNER_SERVICES` (default `auth records`, ADR 041) the schema belongs to
    `own_<service>` (password `<SERVICE>_OWNER_DB_PASSWORD`, connection limit 3), and
    `svc_<service>` may only select, insert, update and delete rows of the tables the owner
    creates and use their sequences, with no access to `schema_migrations`. Without it,
    `svc_<service>` owns the schema (ADR 033).
- Passwords come from the root `.env` (`*_DB_PASSWORD`, `HUB_BUS_DB_PASSWORD`); the script
  refuses to run when one is empty. Nothing in the script is a secret.
- No port is published: services reach Postgres as `postgres:5432` on the internal network.
- Migrations of `records` run in the one-shot container `records-migrate` as `own_records`
  before the service starts (see `packages/service-kit`); neither role can touch another
  schema.
- A database created before ADR 041 is not converted: remove its volume and let the script
  create it again.

Every statement is idempotent, so adding a service to an existing database is a second run
of the script with `HUB_SERVICES` set to the new service:

```sh
docker compose -f infrastructure/compose.yaml exec -e HUB_SERVICES=calendar \
  -e CALENDAR_DB_PASSWORD=... postgres /docker-entrypoint-initdb.d/10-hub-schemas.sh
```
