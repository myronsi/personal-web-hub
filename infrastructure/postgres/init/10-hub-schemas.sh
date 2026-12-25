#!/usr/bin/env bash
set -euo pipefail

HUB_SERVICES="${HUB_SERVICES:-auth ai records notifications}"
HUB_OWNER_SERVICES="${HUB_OWNER_SERVICES-auth records}"

require() {
  if [ -z "${!1:-}" ]; then
    echo "postgres init: $1 must be set (see .env.example)" >&2
    exit 1
  fi
}

psql_admin() {
  psql -v ON_ERROR_STOP=1 --no-psqlrc --quiet --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" "$@"
}

require HUB_BUS_DB_PASSWORD

echo "postgres init: database hardening, extensions, bus schema"
psql_admin -v db="$POSTGRES_DB" -v bus_pw="$HUB_BUS_DB_PASSWORD" <<'SQL'
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA IF NOT EXISTS extensions;
REVOKE ALL ON SCHEMA extensions FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS vector SCHEMA extensions;

SELECT format('CREATE ROLE hub_bus LOGIN PASSWORD %L', :'bus_pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hub_bus') \gexec
ALTER ROLE hub_bus WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'bus_pw';
ALTER ROLE hub_bus CONNECTION LIMIT 60;
GRANT CONNECT ON DATABASE :"db" TO hub_bus;
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION hub_bus;
ALTER ROLE hub_bus SET search_path = pgboss;
SQL

login_role() {
  psql_admin -v db="$POSTGRES_DB" -v svc="$1" -v role="$2" -v pw="$3" -v connections="$4" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'role', :'pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role') \gexec
ALTER ROLE :"role" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
ALTER ROLE :"role" CONNECTION LIMIT :connections;
GRANT CONNECT ON DATABASE :"db" TO :"role";
GRANT USAGE ON SCHEMA extensions TO :"role";
ALTER ROLE :"role" SET search_path = :"svc", extensions;
SQL
}

for service in $HUB_SERVICES; do
  if ! [[ "$service" =~ ^[a-z][a-z0-9_]*$ ]]; then
    echo "postgres init: invalid service name '$service'" >&2
    exit 1
  fi
  prefix="$(echo "$service" | tr '[:lower:]' '[:upper:]')"
  password_var="${prefix}_DB_PASSWORD"
  require "$password_var"
  echo "postgres init: schema and role for $service"
  login_role "$service" "svc_${service}" "${!password_var}" 20
  if [[ " $HUB_OWNER_SERVICES " != *" $service "* ]]; then
    psql_admin -v svc="$service" -v role="svc_${service}" <<'SQL'
CREATE SCHEMA IF NOT EXISTS :"svc" AUTHORIZATION :"role";
REVOKE ALL ON SCHEMA :"svc" FROM PUBLIC;
SQL
    continue
  fi
  password_var="${prefix}_OWNER_DB_PASSWORD"
  require "$password_var"
  login_role "$service" "own_${service}" "${!password_var}" 3
  psql_admin -v svc="$service" -v role="svc_${service}" -v owner="own_${service}" <<'SQL'
CREATE SCHEMA IF NOT EXISTS :"svc" AUTHORIZATION :"owner";
REVOKE ALL ON SCHEMA :"svc" FROM PUBLIC;
GRANT USAGE ON SCHEMA :"svc" TO :"role";
SET ROLE :"owner";
CREATE TABLE IF NOT EXISTS :"svc".schema_migrations (
  id text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
RESET ROLE;
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA :"svc"
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA :"svc"
  GRANT USAGE, SELECT ON SEQUENCES TO :"role";
SQL
done

echo "postgres init: done"
