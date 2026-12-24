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
identity_main="https://github.com/$repo/.github/workflows/ci.yml@refs/heads/main"

if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]; then
  echo "containers of project $project exist; refusing to touch them"
  exit 1
fi

work="$(mktemp -d)"
api="$work/api"
registry_name="hub-deploy-test-registry-$$"
server_pid=""
failures=0

cleanup() {
  docker ps -aq --filter "label=com.docker.compose.project=$project" | xargs -r docker rm -f >/dev/null
  docker network rm "${project}_edge" >/dev/null 2>&1 || true
  docker rm -f -v "$registry_name" >/dev/null 2>&1 || true
  for sha in "$good" "$bad" "$other_branch" "$unsigned"; do docker rmi "${registry:-none}/hub-test:$sha" >/dev/null 2>&1 || true; done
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
docker tag "$registry/hub-test:$good" "$registry/hub-test:$other_branch"
for sha in "$good" "$bad" "$other_branch" "$unsigned"; do docker push -q "$registry/hub-test:$sha" >/dev/null; done

digest_of() {
  docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$registry/hub-test:$1" | grep -m1 "^$registry/hub-test@" | sed 's/.*@//'
}

{
  echo "$(digest_of "$good") $identity_main $good"
  echo "$(digest_of "$bad") $identity_main $bad"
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
grep -qxF "${1#*@} ${flag[--certificate-identity]:-} ${flag[--certificate-github-workflow-sha]:-}" "$HUB_TEST_SIGNATURES"
COSIGN
chmod +x "$work/bin/cosign"

release() {
  local sha="$1" src="$work/src/example-hub-$1"
  mkdir -p "$src/infrastructure/deploy" "$api/repos/$repo/tarball"
  cp "$here/fixture/compose.yaml" "$src/infrastructure/compose.yaml"
  cp "$here/../check-compose.py" "$src/infrastructure/deploy/check-compose.py"
  [ "${2:-}" != escaping ] || ln -s /etc "$src/infrastructure/outside"
  tar -czf "$api/repos/$repo/tarball/$sha" -C "$work/src" "example-hub-$sha"
}

green() {
  mkdir -p "$api/repos/$repo/actions/workflows/ci.yml"
  printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"%s","event":"%s","conclusion":"success","repository":{"full_name":"%s"}}]}' \
    "$1" "${2:-main}" "${3:-push}" "${4:-$repo}" >"$api/repos/$repo/actions/workflows/ci.yml/runs"
}

for sha in "$good" "$bad" "$missing" "$other_branch" "$unsigned"; do release "$sha"; done
release "$escaping" escaping
printf 'HUB_TEST_REGISTRY=%s\n' "$registry" >"$work/hub.env"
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
    HUB_HEALTH_TIMEOUT=60 HUB_ENV_FILE="$work/hub.env" HUB_GITHUB_API="http://127.0.0.1:$port" \
    bash "$deploy" >"$work/out" 2>&1
}

running() {
  docker inspect "${project}-app-1" --format '{{.Config.Image}} {{.State.Health.Status}} {{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null
}

started_at() {
  docker inspect "${project}-app-1" --format '{{.State.StartedAt}}'
}

green "$good"
run_deploy || fail "good commit: deploy exited $?"
[ "$(running)" = "$registry/hub-test:$good healthy $project" ] || fail "good commit: running '$(running)'"
docker network inspect "${project}_edge" >/dev/null 2>&1 || fail "good commit: network ${project}_edge missing"
[ "$(cat "$work/state/current")" = "$good" ] || fail "good commit: not recorded as current"
grep -q "deployed $good" "$work/out" || fail "good commit: no deployed line"

green "$bad"
if run_deploy; then fail "bad commit: deploy exited 0"; fi
[ "$(running)" = "$registry/hub-test:$good healthy $project" ] || fail "bad commit: running '$(running)'"
grep -qx "rollback: $bad failed health checks, running $good" "$work/out" || fail "bad commit: no rollback line"
grep -qx "$bad" "$work/state/failed" || fail "bad commit: not recorded as failed"
[ "$(cat "$work/state/current")" = "$good" ] || fail "bad commit: current changed"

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
  grep -qx "image $registry/hub-test:$sha has no valid signature from ci.yml on main for $sha, nothing started" "$work/out" ||
    fail "no valid signature for $sha: no refusal line"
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
grep -qx "$escaping" "$work/state/failed" || fail "link out of the tarball: not recorded as failed"
[ "$(started_at)" = "$before" ] || fail "link out of the tarball: the container was restarted"
[ ! -e "$work/state/releases/$escaping/infrastructure/outside" ] || fail "link out of the tarball: the link was extracted"

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "all rollback checks passed"
