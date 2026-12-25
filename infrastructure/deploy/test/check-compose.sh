#!/usr/bin/env bash
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
compose_file="$here/../../compose.yaml"
checker="$here/../check-compose.py"
python="${PYTHON:-python3}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0

check() {
  env "$@" docker compose -f "$compose_file" ${extra_files:-} ${project:-} --profile '*' config --format json \
    | "$python" "$checker" >"$work/out" 2>&1
}

expect_pass() {
  local name="$1"
  shift
  if check "$@"; then
    echo "ok   $name"
  else
    echo "FAIL $name: expected pass"
    cat "$work/out"
    failures=$((failures + 1))
  fi
}

expect_fail() {
  local name="$1" pattern="$2"
  shift 2
  if check "$@"; then
    echo "FAIL $name: expected failure"
    cat "$work/out"
    failures=$((failures + 1))
  elif grep -q -- "$pattern" "$work/out" && ! grep -q Traceback "$work/out"; then
    echo "ok   $name"
  else
    echo "FAIL $name: output lacks '$pattern'"
    cat "$work/out"
    failures=$((failures + 1))
  fi
}

expect_pass "defaults stay within the limits"
grep -q 'memory limits: 5484.0 MiB of 6144 MiB' "$work/out" || {
  echo "FAIL defaults: memory sum line missing"
  cat "$work/out"
  failures=$((failures + 1))
}
expect_pass "a Tailscale address is accepted" HUB_BIND_ADDRESS=100.64.0.1
expect_pass "a Tailscale IPv6 address is accepted" HUB_BIND_ADDRESS=fd7a:115c:a1e0::1
expect_fail "a public address is refused" "traefik publishes 8080 on 192.0.2.10" HUB_BIND_ADDRESS=192.0.2.10
expect_fail "just above the Tailscale range" "traefik publishes 8080 on 100.128.0.1" HUB_BIND_ADDRESS=100.128.0.1
expect_fail "just below the Tailscale range" "traefik publishes 8080 on 100.63.255.255" HUB_BIND_ADDRESS=100.63.255.255
expect_fail "a host name is refused" "no compose configuration to check" HUB_BIND_ADDRESS=localhost
expect_fail "a bare 0 is refused" "no compose configuration to check" HUB_BIND_ADDRESS=0
expect_pass "memory sum just under 6 GiB" LLM_MEMORY_LIMIT=4159m
expect_fail "memory sum of 6 GiB" "memory limits: 6144.0 MiB of 6144 MiB" LLM_MEMORY_LIMIT=4160m
expect_fail "port bound to every address" "traefik publishes 8080 on 0.0.0.0" HUB_BIND_ADDRESS=0.0.0.0
expect_fail "port bound to every IPv6 address" "traefik publishes 8080 on ::" HUB_BIND_ADDRESS=::
expect_fail "every IPv6 address written out" "traefik publishes 8080 on 0:0:0:0:0:0:0:0" HUB_BIND_ADDRESS=0:0:0:0:0:0:0:0
expect_fail "port 443 is taken by the sites" "traefik publishes 443, " HUB_HTTP_PORT=443
expect_fail "port 80 is taken by the sites" "traefik publishes 80, " HUB_HTTP_PORT=80
project="-p other-name" expect_fail "project name differs" "project name is other-name"

printf 'services:\n  records:\n    mem_limit: !reset null\n' >"$work/no-limit.yaml"
extra_files="-f $work/no-limit.yaml" expect_fail "service without memory limit" "records has no memory limit"

printf 'services:\n  records-migrate:\n    mem_limit: !reset null\n' >"$work/no-step-limit.yaml"
extra_files="-f $work/no-step-limit.yaml" expect_fail "migration step without memory limit" "records-migrate has no memory limit"

owners=(AUTH_OWNER_DATABASE_URL=postgres://own_auth@postgres:5432/hub RECORDS_OWNER_DATABASE_URL=postgres://own_records@postgres:5432/hub)
expect_pass "owner connections in the migration steps" "${owners[@]}"
expect_fail "an owner connection in .env for a service" "auth has the connection of an owner role in DATABASE_URL" "${owners[@]}" AUTH_DATABASE_URL=postgres://own_auth@postgres:5432/hub
if grep -q "postgres://" "$work/out"; then
  echo "FAIL the refusal prints the connection string"
  failures=$((failures + 1))
fi
printf 'services:\n  records:\n    environment:\n      DATABASE_URL: ${RECORDS_OWNER_DATABASE_URL:-}\n' >"$work/owner.yaml"
extra_files="-f $work/owner.yaml" expect_fail "a service given the owner variable" "records has the connection of an owner role in DATABASE_URL" "${owners[@]}"

printf 'services:\n  traefik:\n    network_mode: host\n    ports: !reset []\n    networks: !reset []\n' >"$work/host.yaml"
extra_files="-f $work/host.yaml" expect_fail "host network" "traefik uses the host network"

printf 'services:\n  records:\n    mem_limit: 269064602\n' >"$work/fractions.yaml"
extra_files="-f $work/fractions.yaml" expect_fail "fractions of MiB add up to 6 GiB" "memory limits reach 6144.2 MiB" LLM_MEMORY_LIMIT=4361656730

unawaited() {
  docker compose -f "$compose_file" ${extra_files:-} --profile '*' config --format json | "$python" -c '
import json, sys
services = json.load(sys.stdin)["services"]
awaited = {name for service in services.values() for name, wait in service.get("depends_on", {}).items()
           if wait["condition"] == "service_completed_successfully"}
sys.stdout.write(" ".join(n for n, s in services.items() if s.get("restart") == "no" and n not in awaited))
'
}

expect_unawaited() {
  local name="$1" expected="$2" left
  if left="$(unawaited)" && [ "$left" = "$expected" ]; then
    echo "ok   $name"
  else
    echo "FAIL $name: nothing waits for '$left'"
    failures=$((failures + 1))
  fi
}

expect_unawaited "every one-shot step is waited for" ""
printf 'services:\n  records:\n    depends_on: !override\n      postgres:\n        condition: service_healthy\n' >"$work/unawaited.yaml"
extra_files="-f $work/unawaited.yaml" expect_unawaited "a one-shot step nobody waits for is found" records-migrate

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "all compose checks passed"
