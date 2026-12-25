#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
deploy="$here/../hub-deploy.sh"
project=personal-web-hub
repo=example/hub
busybox=busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028
registry_image=registry:3.0.0@sha256:6c5666b861f3505b116bb9aa9b25175e71210414bd010d92035ff64018f9457e
good=$(printf 'a%.0s' {1..40})
bad=$(printf 'b%.0s' {1..40})
missing=$(printf 'c%.0s' {1..40})
escaping=$(printf 'd%.0s' {1..40})
other_branch=$(printf 'e%.0s' {1..40})
unsigned=$(printf 'f%.0s' {1..40})
next=$(printf '1%.0s' {1..40})
corrupt=$(printf '2%.0s' {1..40})
broken_migration=$(printf '3%.0s' {1..40})
stuck=$(printf '4%.0s' {1..40})
newer=$(printf '5%.0s' {1..40})
lone=$(printf '6%.0s' {1..40})
identity_main="https://github.com/$repo/.github/workflows/ci.yml@refs/heads/main"

if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]; then
  echo "containers of project $project exist; refusing to touch them"
  exit 1
fi

work="$(mktemp -d)"
api="$work/api"
registry_name="hub-deploy-test-registry-$$"
blocker_name="hub-deploy-test-port-$$"
server_pid=""
failures=0

cleanup() {
  docker ps -aq --filter "label=com.docker.compose.project=$project" | xargs -r docker rm -f >/dev/null
  docker network rm "${project}_edge" >/dev/null 2>&1 || true
  docker rm -f -v "$registry_name" "$blocker_name" >/dev/null 2>&1 || true
  for sha in "$good" "$bad" "$other_branch" "$unsigned" "$next" "$broken_migration" "$stuck" "$newer" "$lone"; do docker rmi "${registry:-none}/hub-test:$sha" >/dev/null 2>&1 || true; done
  [ -z "$server_pid" ] || kill "$server_pid" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

fail() {
  echo "FAIL $1"
  sed 's/^/     /' "$work/out" 2>/dev/null || true
  failures=$((failures + 1))
}

docker run -d -q --name "$registry_name" -p 127.0.0.1::5000 "$registry_image" >/dev/null
registry="127.0.0.1:$(docker port "$registry_name" 5000/tcp | head -n 1 | sed 's/.*://')"
printf 'FROM %s\nRUN touch /healthy\n' "$busybox" | docker build -q -t "$registry/hub-test:$good" - >/dev/null
printf 'FROM %s\n' "$busybox" | docker build -q -t "$registry/hub-test:$bad" - >/dev/null
printf 'FROM %s\nRUN touch /healthy /unsigned\n' "$busybox" | docker build -q -t "$registry/hub-test:$unsigned" - >/dev/null
printf 'FROM %s\nRUN touch /healthy /broken-migration\n' "$busybox" | docker build -q -t "$registry/hub-test:$broken_migration" - >/dev/null
printf 'FROM %s\nRUN touch /healthy /stuck-migration\n' "$busybox" | docker build -q -t "$registry/hub-test:$stuck" - >/dev/null
docker tag "$registry/hub-test:$good" "$registry/hub-test:$other_branch"
docker tag "$registry/hub-test:$good" "$registry/hub-test:$next"
docker tag "$registry/hub-test:$good" "$registry/hub-test:$newer"
docker tag "$registry/hub-test:$good" "$registry/hub-test:$lone"
for sha in "$good" "$bad" "$other_branch" "$unsigned" "$next" "$broken_migration" "$stuck" "$newer" "$lone"; do docker push -q "$registry/hub-test:$sha" >/dev/null; done

digest_of() {
  docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$registry/hub-test:$1" | grep -m1 "^$registry/hub-test@" | sed 's/.*@//'
}

{
  echo "$(digest_of "$good") $identity_main $good"
  echo "$(digest_of "$bad") $identity_main $bad"
  echo "$(digest_of "$next") $identity_main $next"
  echo "$(digest_of "$broken_migration") $identity_main $broken_migration"
  echo "$(digest_of "$stuck") $identity_main $stuck"
  echo "$(digest_of "$newer") $identity_main $newer"
  echo "$(digest_of "$lone") $identity_main $lone"
  echo "$(digest_of "$other_branch") https://github.com/$repo/.github/workflows/ci.yml@refs/heads/feature $other_branch"
} >"$work/signatures"

mkdir -p "$work/bin"
cat >"$work/bin/cosign" <<'COSIGN'
#!/usr/bin/env bash
set -euo pipefail
[ "$1" = verify ] || exit 2
shift
declare -A flag
while [ $# -gt 1 ]; do
  flag["$1"]="$2"
  shift 2
done
[ "${flag[--certificate-oidc-issuer]:-}" = https://token.actions.githubusercontent.com ] || exit 1
[ "${flag[--certificate-github-workflow-trigger]:-}" = push ] || exit 1
grep -qxF "${1#*@} ${flag[--certificate-identity]:-} ${flag[--certificate-github-workflow-sha]:-}" "$HUB_TEST_SIGNATURES" || {
  printf 'Verification for %s --\nerror during command execution: no matching signatures for %s\n' "$1" "${1#*@}" >&2
  exit 1
}
COSIGN
chmod +x "$work/bin/cosign"

release() {
  local sha="$1" src="$work/src/example-hub-$1"
  mkdir -p "$src/infrastructure/deploy" "$api/repos/$repo/tarball"
  cp "$here/fixture/compose.yaml" "$src/infrastructure/compose.yaml"
  cp "$here/../check-compose.py" "$src/infrastructure/deploy/check-compose.py"
  mkdir -p "$src/services/app"
  echo outside >"$src/README.md"
  echo outside >"$src/services/app/main.ts"
  [ "${2:-}" != escaping ] || ln -s /etc "$src/infrastructure/outside"
  case "$sha" in
    "$lone") sed -i 's|^services:$|&\n  lone-migrate: {image: "${HUB_TEST_REGISTRY:-}/hub-test:${HUB_IMAGE_TAG:-dev}", command: [sleep, "600"], restart: "no", mem_limit: 16m, networks: [edge]}|' "$src/infrastructure/compose.yaml" ;;
    "$next" | "$newer") sed -i 's/APP_PORT/NEXT_PORT/' "$src/infrastructure/compose.yaml" ;;
  esac
  tar -czf "$api/repos/$repo/tarball/$sha" -C "$work/src" "example-hub-$sha"
}

green() {
  mkdir -p "$api/repos/$repo/actions/workflows/ci.yml"
  printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"%s","event":"%s","conclusion":"success","repository":{"full_name":"%s"}}]}' \
    "$1" "${2:-main}" "${3:-push}" "${4:-$repo}" >"$api/repos/$repo/actions/workflows/ci.yml/runs"
}

for sha in "$good" "$bad" "$missing" "$other_branch" "$unsigned" "$next" "$broken_migration" "$stuck" "$newer" "$lone"; do release "$sha"; done
release "$escaping" escaping
echo "not a tarball" >"$api/repos/$repo/tarball/$corrupt"

settings() {
  printf 'HUB_TEST_REGISTRY=%s\n' "$registry" >"$work/hub.env"
  [ $# -eq 0 ] || printf '%s\n' "$@" >>"$work/hub.env"
}
settings
mkdir -p "$work/state"

port="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
python3 -m http.server --bind 127.0.0.1 --directory "$api" "$port" >/dev/null 2>&1 &
server_pid=$!
for _ in $(seq 50); do
  curl -fs "http://127.0.0.1:$port/" >/dev/null && break
  sleep 0.1
done

run_deploy() {
  PATH="$work/bin:$PATH" HUB_TEST_SIGNATURES="$work/signatures" STATE_DIRECTORY="$work/state" HUB_REPOSITORY="$repo" HUB_PROFILES="core services" \
    HUB_HEALTH_TIMEOUT="${1:-60}" HUB_ENV_FILE="$work/hub.env" HUB_GITHUB_API="http://127.0.0.1:$port" \
    bash "$deploy" >"$work/out" 2>&1
}

running() {
  docker inspect "${project}-app-1" --format '{{.Config.Image}} {{.State.Health.Status}} {{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null
}

migration_exit() {
  docker inspect "${project}-app-migrate-1" --format '{{.State.Status}} {{.State.ExitCode}}'
}

started_at() {
  docker inspect "${project}-app-1" --format '{{.State.StartedAt}}'
}

green "$stuck"
if run_deploy 20; then fail "stuck first deploy: deploy exited 0"; fi
grep -qx "deploy of $stuck failed health checks, nothing to roll back to" "$work/out" || fail "stuck first deploy: no refusal line"
grep -qx "$stuck" "$work/state/failed" || fail "stuck first deploy: not recorded as failed"
[ "$(migration_exit | cut -d' ' -f1)" = exited ] || fail "stuck first deploy: migration step is '$(migration_exit)'"
[ ! -e "$work/state/current" ] && [ -z "$(ls "$work/state/releases")" ] || fail "stuck first deploy: left a release behind"
sed -i "/^$stuck\$/d" "$work/state/failed"

green "$good"
run_deploy || fail "good commit: deploy exited $?"
[ "$(running)" = "$registry/hub-test:$good healthy $project" ] || fail "good commit: running '$(running)'"
docker network inspect "${project}_edge" >/dev/null 2>&1 || fail "good commit: network ${project}_edge missing"
[ "$(cat "$work/state/current")" = "$good" ] || fail "good commit: not recorded as current"
grep -q "deployed $good" "$work/out" || fail "good commit: no deployed line"
[ "$(ls "$work/state/releases/$good")" = infrastructure ] || fail "good commit: unpacked more than infrastructure/: $(ls "$work/state/releases/$good")"
[ "$(migration_exit)" = "exited 0" ] || fail "good commit: migration step is '$(migration_exit)'"

green "$bad"
if run_deploy; then fail "bad commit: deploy exited 0"; fi
[ "$(running)" = "$registry/hub-test:$good healthy $project" ] || fail "bad commit: running '$(running)'"
grep -qx "rollback: $bad failed health checks, running $good" "$work/out" || fail "bad commit: no rollback line"
grep -qx "$bad" "$work/state/failed" || fail "bad commit: not recorded as failed"
[ "$(cat "$work/state/current")" = "$good" ] || fail "bad commit: current changed"

green "$broken_migration"
if run_deploy; then fail "broken migration: deploy exited 0"; fi
[ "$(running)" = "$registry/hub-test:$good healthy $project" ] || fail "broken migration: running '$(running)'"
grep -qx "rollback: $broken_migration failed health checks, running $good" "$work/out" || fail "broken migration: no rollback line"
grep -qx "$broken_migration" "$work/state/failed" || fail "broken migration: not recorded as failed"
[ "$(cat "$work/state/current")" = "$good" ] || fail "broken migration: current changed"
[ "$(migration_exit)" = "exited 0" ] || fail "broken migration: after the rollback the migration step is '$(migration_exit)'"

green "$stuck"
if run_deploy 20; then fail "stuck migration: deploy exited 0"; fi
[ "$(running)" = "$registry/hub-test:$good healthy $project" ] || fail "stuck migration: running '$(running)'"
grep -qx "rollback: $stuck failed health checks, running $good" "$work/out" || fail "stuck migration: no rollback line"
grep -qx "$stuck" "$work/state/failed" || fail "stuck migration: not recorded as failed"
[ "$(migration_exit)" = "exited 0" ] || fail "stuck migration: after the rollback the migration step is '$(migration_exit)'"

green "$lone"
if run_deploy; then fail "migration nothing waits for: deploy exited 0"; fi
[ "$(running)" = "$registry/hub-test:$good healthy $project" ] || fail "migration nothing waits for: running '$(running)'"
grep -qx "rollback: $lone failed health checks, running $good" "$work/out" || fail "migration nothing waits for: no rollback line"
grep -qx "$lone" "$work/state/failed" || fail "migration nothing waits for: not recorded as failed"
[ "$(cat "$work/state/current")" = "$good" ] || fail "migration nothing waits for: current changed"

before="$(started_at)"
run_deploy || fail "next run after rollback: exited $?"
[ "$(started_at)" = "$before" ] || fail "next run after rollback: the container was restarted"

green "$missing"
run_deploy || fail "missing image: exited $?"
! grep -qx "$missing" "$work/state/failed" || fail "missing image: marked failed"

for sha in "$other_branch" "$unsigned"; do
  green "$sha"
  before="$(started_at)"
  if run_deploy; then fail "no valid signature for $sha: deploy exited 0"; fi
  grep -qxF "image $registry/hub-test:$sha has no valid signature from ci.yml on main for $sha, nothing started: error during command execution: no matching signatures for $(digest_of "$sha")" "$work/out" ||
    fail "no valid signature for $sha: no refusal line with cosign's reason"
  ! grep -qx "$sha" "$work/state/failed" || fail "no valid signature for $sha: marked failed"
  [ "$(started_at)" = "$before" ] || fail "no valid signature for $sha: the container was restarted"
done

for answer in "../../../etc/passwd main push $repo" "$good develop push $repo" "$good main pull_request $repo" "$good main push other/repo" "${good:0:39} main push $repo"; do
  read -r sha branch event full_name <<<"$answer"
  green "$sha" "$branch" "$event" "$full_name"
  before="$(started_at)"
  run_deploy || fail "untrusted answer '$answer': exited $?"
  grep -qx "no trusted green run of main in the API answer" "$work/out" || fail "untrusted answer '$answer': not refused"
  [ "$(started_at)" = "$before" ] || fail "untrusted answer '$answer': the container was restarted"
done
[ "$(ls "$work/state/releases")" = "$good" ] || fail "untrusted answer: releases holds '$(ls "$work/state/releases")'"

green "$escaping"
before="$(started_at)"
if run_deploy; then fail "link out of the tarball: deploy exited 0"; fi
grep -q "^security refusal: the tarball of $escaping holds an unsafe entry (.*outside.*), nothing started; this is the commit's content, not a disk failure$" "$work/out" ||
  fail "link out of the tarball: no security refusal line"
! grep -qx "$escaping" "$work/state/failed" || fail "link out of the tarball: marked failed"
[ "$(started_at)" = "$before" ] || fail "link out of the tarball: the container was restarted"
[ ! -e "$work/state/releases/$escaping/infrastructure/outside" ] || fail "link out of the tarball: the link was extracted"

green "$corrupt"
if run_deploy; then fail "corrupt tarball: deploy exited 0"; fi
grep -q "^could not unpack infrastructure/ of $corrupt: .*, trying again at the next run$" "$work/out" || fail "corrupt tarball: no unpack line"
! grep -qx "$corrupt" "$work/state/failed" || fail "corrupt tarball: marked failed"
[ "$(started_at)" = "$before" ] || fail "corrupt tarball: the container was restarted"

green "$next"
settings APP_MEMORY=7g
before="$(started_at)"
if run_deploy; then fail "settings over the limit: deploy exited 0"; fi
grep -qx "the server settings break a limit for $next, nothing started" "$work/out" || fail "settings over the limit: no refusal line"
! grep -qx "$next" "$work/state/failed" || fail "settings over the limit: marked failed"
[ "$(started_at)" = "$before" ] || fail "settings over the limit: the container was restarted"

settings SIDE_IMAGE=busybox:1.37.0
if run_deploy; then fail "image by tag only: deploy exited 0"; fi
grep -qx "image busybox:1.37.0 is neither pinned by digest nor a hub image tagged $next, nothing started" "$work/out" || fail "image by tag only: no refusal line"
! grep -qx "$next" "$work/state/failed" || fail "image by tag only: marked failed"
[ "$(started_at)" = "$before" ] || fail "image by tag only: the container was restarted"

busy="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
docker run -d -q --name "$blocker_name" -p "127.0.0.1:$busy:80" "$busybox" sleep 600 >/dev/null
settings "NEXT_PORT=$busy"
: >"$work/state/tries"
for try in "$next first" "$next second" "$newer first" "$newer second"; do
  read -r sha nth <<<"$try"
  green "$sha"
  if run_deploy; then fail "busy port, $nth try of $sha: deploy exited 0"; fi
  grep -qx "rollback: $sha did not start (not a failed health check, not marked failed), running $good" "$work/out" || fail "busy port, $nth try of $sha: no rollback line"
  [ "$(running)" = "$registry/hub-test:$good healthy $project" ] || fail "busy port, $nth try of $sha: running '$(running)'"
  ! grep -qx "$sha" "$work/state/failed" || fail "busy port, $nth try of $sha: marked failed"
done
if run_deploy; then fail "busy port, third try: deploy exited 0"; fi
grep -qx "rollback: $newer did not start 3 times (not a failed health check), not trying it again, running $good" "$work/out" || fail "busy port, third try: no give-up line"
grep -qx "$newer" "$work/state/failed" || fail "busy port, third try: not given up"
docker rm -f "$blocker_name" >/dev/null

settings
run_deploy || fail "run after giving up: exited $?"
[ ! -s "$work/out" ] || fail "run after giving up: the commit was touched again"

green "$next"
run_deploy || fail "another commit after giving up: exited $?"
[ "$(running)" = "$registry/hub-test:$next healthy $project" ] || fail "another commit after giving up: running '$(running)'"
[ "$(cat "$work/state/current")" = "$next" ] || fail "another commit after giving up: not recorded as current"

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "all rollback checks passed"
