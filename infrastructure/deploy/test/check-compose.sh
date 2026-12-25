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
grep -q 'memory limits: 5036.0 MiB of 6144 MiB' "$work/out" || {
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
expect_pass "memory sum just under 6 GiB" LLM_MEMORY_LIMIT=4607m
expect_fail "memory sum of 6 GiB" "memory limits: 6144.0 MiB of 6144 MiB" LLM_MEMORY_LIMIT=4608m
expect_fail "port bound to every address" "traefik publishes 8080 on 0.0.0.0" HUB_BIND_ADDRESS=0.0.0.0
expect_fail "port bound to every IPv6 address" "traefik publishes 8080 on ::" HUB_BIND_ADDRESS=::
expect_fail "every IPv6 address written out" "traefik publishes 8080 on 0:0:0:0:0:0:0:0" HUB_BIND_ADDRESS=0:0:0:0:0:0:0:0
expect_fail "port 443 is taken by the sites" "traefik publishes 443, " HUB_HTTP_PORT=443
expect_fail "port 80 is taken by the sites" "traefik publishes 80, " HUB_HTTP_PORT=80
project="-p other-name" expect_fail "project name differs" "project name is other-name"

printf 'services:\n  records:\n    mem_limit: !reset null\n' >"$work/no-limit.yaml"
extra_files="-f $work/no-limit.yaml" expect_fail "service without memory limit" "records has no memory limit"

printf 'services:\n  traefik:\n    network_mode: host\n    ports: !reset []\n    networks: !reset []\n' >"$work/host.yaml"
extra_files="-f $work/host.yaml" expect_fail "host network" "traefik uses the host network"

printf 'services:\n  records:\n    mem_limit: 269064602\n' >"$work/fractions.yaml"
extra_files="-f $work/fractions.yaml" expect_fail "fractions of MiB add up to 6 GiB" "memory limits reach 6144.2 MiB" LLM_MEMORY_LIMIT=4831418778

printf 'services:\n  records:\n    restart: !reset null\n' >"$work/no-restart.yaml"
extra_files="-f $work/no-restart.yaml" expect_fail "service without restart policy" "records has no restart policy"

printf "services:\n  records:\n    restart: 'no'\n" >"$work/lone-step.yaml"
extra_files="-f $work/lone-step.yaml" expect_fail "restart no that nobody waits for" "records has restart no, but no service waits for it"

cat >"$work/step.yaml" <<'STEP'
services:
  records-migrate:
    image: busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028
    restart: 'no'
    mem_limit: 16m
  records:
    depends_on:
      records-migrate:
        condition: service_completed_successfully
STEP
extra_files="-f $work/step.yaml" expect_pass "restart no for a step that a service waits for"

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "all compose checks passed"
