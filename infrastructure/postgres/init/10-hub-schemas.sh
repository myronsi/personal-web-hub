#!/usr/bin/env bash
# Runs once, when the Postgres data directory is created (docker-entrypoint-initdb.d).
# Creates the pgvector extension, the pg-boss bus schema and, for every service, a schema
# and a login role that has rights only on that schema. Passwords come from the
# environment (see infrastructure/.env.example); nothing here is a secret.
#
# To add a service later on an existing database, run this script by hand with
# HUB_SERVICES set to the new service: every statement is idempotent.
set -euo pipefail

HUB_SERVICES="${HUB_SERVICES:-auth ai records notifications}"

require() {
  if [ -z "${!1:-}" ]; then
    echo "postgres init: $1 must be set (see infrastructure/.env.example)" >&2
    exit 1
  fi
}

psql_admin() {
  psql -v ON_ERROR_STOP=1 --no-psqlrc --quiet --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" "$@"
}

require HUB_BUS_DB_PASSWORD

echo "postgres init: database hardening, extensions, bus schema"
psql_admin -v db="$POSTGRES_DB" -v bus_pw="$HUB_BUS_DB_PASSWORD" <<'SQL'
-- Nobody but explicitly granted roles may connect or create objects in public.
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

-- pgvector lives in its own schema; services get USAGE on it.
CREATE SCHEMA IF NOT EXISTS extensions;
REVOKE ALL ON SCHEMA extensions FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS vector SCHEMA extensions;

-- Shared bus: the pg-boss schema is owned by one role that every service connects as
-- for queues (BUS_DATABASE_URL). It holds jobs, not domain data.
SELECT format('CREATE ROLE hub_bus LOGIN PASSWORD %L', :'bus_pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hub_bus') \gexec
ALTER ROLE hub_bus WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'bus_pw';
ALTER ROLE hub_bus CONNECTION LIMIT 40;
GRANT CONNECT ON DATABASE :"db" TO hub_bus;
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION hub_bus;
ALTER ROLE hub_bus SET search_path = pgboss;
SQL

for service in $HUB_SERVICES; do
  if ! [[ "$service" =~ ^[a-z][a-z0-9_]*$ ]]; then
    echo "postgres init: invalid service name '$service'" >&2
    exit 1
  fi
  password_var="$(echo "$service" | tr '[:lower:]' '[:upper:]')_DB_PASSWORD"
  require "$password_var"
  echo "postgres init: schema and role for $service"
  psql_admin -v db="$POSTGRES_DB" -v svc="$service" -v role="svc_${service}" -v pw="${!password_var}" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'role', :'pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role') \gexec
ALTER ROLE :"role" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
ALTER ROLE :"role" CONNECTION LIMIT 20;
GRANT CONNECT ON DATABASE :"db" TO :"role";
-- The service owns its schema (migrations create tables there) and nothing else.
CREATE SCHEMA IF NOT EXISTS :"svc" AUTHORIZATION :"role";
REVOKE ALL ON SCHEMA :"svc" FROM PUBLIC;
GRANT USAGE ON SCHEMA extensions TO :"role";
ALTER ROLE :"role" SET search_path = :"svc", extensions;
SQL
done

echo "postgres init: done"
