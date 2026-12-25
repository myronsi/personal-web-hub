#!/usr/bin/env bash
set -euo pipefail

: "${HUB_REPOSITORY:?}" "${HUB_PROFILES:?}" "${STATE_DIRECTORY:?}"
env_file="${HUB_ENV_FILE:-/etc/personal-web-hub/hub.env}"
api="${HUB_GITHUB_API:-https://api.github.com}"
health_timeout="${HUB_HEALTH_TIMEOUT:-180}"
project=personal-web-hub
identity="https://github.com/$HUB_REPOSITORY/.github/workflows/ci.yml@refs/heads/main"
state="$STATE_DIRECTORY"

exec 9>"$state/lock"
flock -n 9 || exit 0

latest_green() {
  curl -fsS --max-time 30 -H 'Accept: application/vnd.github+json' \
    "$api/repos/$HUB_REPOSITORY/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=1" |
    python3 -c '
import json, os, re, sys
runs = json.load(sys.stdin).get("workflow_runs") or [{}]
run = runs[0]
trusted = (
    run.get("head_branch") == "main"
    and run.get("event") == "push"
    and run.get("conclusion") == "success"
    and (run.get("repository") or {}).get("full_name") == os.environ["HUB_REPOSITORY"]
    and re.fullmatch(r"[0-9a-f]{40}", str(run.get("head_sha", "")))
)
print(run["head_sha"] if trusted else "")
'
}

extract_infrastructure() {
  python3 - "$1" "$2" <<'PY'
import pathlib, sys, tarfile
archive, target = sys.argv[1], pathlib.Path(sys.argv[2])
with tarfile.open(archive) as tar:
    members = []
    for member in tar.getmembers():
        parts = pathlib.PurePosixPath(member.name).parts
        if len(parts) < 2 or parts[1] != "infrastructure":
            continue
        member.name = "/".join(parts[1:])
        members.append(member)
    try:
        tar.extractall(target, members=members, filter="data")
    except getattr(tarfile, "FilterError", ()) as error:
        print(error)
        sys.exit(3)
if not (target / "infrastructure" / "compose.yaml").is_file():
    sys.exit("no infrastructure/compose.yaml in the tarball")
PY
}

compose() {
  local sha="$1"
  shift
  local profiles=()
  for profile in $HUB_PROFILES; do profiles+=(--profile "$profile"); done
  HUB_IMAGE_TAG="$sha" HUB_VERSION="$sha" docker compose -p "$project" --env-file "$env_file" \
    -f "$state/releases/$sha/infrastructure/compose.yaml" "${profiles[@]}" "$@"
}

start() {
  compose "$1" up -d --no-build --pull never --remove-orphans --wait --wait-timeout "$health_timeout"
}

last_line() {
  printf '%s' "${1##*$'\n'}"
}

failed_health() {
  compose "$1" ps -a --format '{{.State}} {{.ExitCode}} {{.Health}}' 2>/dev/null |
    grep -Eq '^(restarting|dead) |^exited [1-9]|unhealthy$'
}

migration_services() {
  compose "$1" config --services | { grep -- '-migrate$' || true; }
}

migrations_done() {
  local names states services=()
  names="$(migration_services "$1")" || return 1
  [ -n "$names" ] || return 0
  mapfile -t services <<<"$names"
  states="$(compose "$1" ps -a --format '{{.State}} {{.ExitCode}}' "${services[@]}")" &&
    [ -n "$states" ] && ! grep -qvx 'exited 0' <<<"$states"
}

stop_migrations() {
  local services=()
  mapfile -t services < <(migration_services "$1")
  [ "${#services[@]}" -eq 0 ] || compose "$1" stop "${services[@]}" >/dev/null 2>&1 ||
    echo "the migration step of $1 could not be stopped"
}

remove_old() {
  local keep="$1" dir image repository
  for dir in "$state"/releases/*; do
    [ "$(basename "$dir")" = "$keep" ] || rm -rf "$dir"
  done
  for image in $(compose "$keep" config --images | grep ":$keep\$" || true); do
    repository="${image%:"$keep"}"
    docker image ls "$repository" --format '{{.Repository}}:{{.Tag}}' | grep -v ":$keep\$" |
      xargs -r docker image rm >/dev/null 2>&1 || true
  done
}

sha="$(latest_green)" || { echo "GitHub API not reachable, trying again at the next run"; exit 0; }
[ -n "$sha" ] || { echo "no trusted green run of main in the API answer"; exit 0; }
current="$(cat "$state/current" 2>/dev/null || true)"
[ "$sha" != "$current" ] || exit 0
! grep -qx "$sha" "$state/failed" 2>/dev/null || exit 0

release="$state/releases/$sha"
archive="$(mktemp)"
trap 'rm -f "$archive"' EXIT
rm -rf "$release"
mkdir -p "$release"
if ! curl -fsSL --max-time 120 -o "$archive" "$api/repos/$HUB_REPOSITORY/tarball/$sha"; then
  rm -rf "$release"
  echo "tarball of $sha not reachable, trying again at the next run"
  exit 0
fi
if error="$(extract_infrastructure "$archive" "$release" 2>&1)"; then
  :
elif [ $? -eq 3 ]; then
  rm -rf "$release"
  echo "security refusal: the tarball of $sha holds an unsafe entry ($(last_line "$error")), nothing started; this is the commit's content, not a disk failure"
  exit 1
else
  rm -rf "$release"
  echo "could not unpack infrastructure/ of $sha: $(last_line "$error"), trying again at the next run"
  exit 1
fi

if ! HUB_IMAGE_TAG="$sha" docker compose -p "$project" --env-file "$env_file" -f "$release/infrastructure/compose.yaml" \
  --profile '*' config --format json | python3 "$release/infrastructure/deploy/check-compose.py"; then
  rm -rf "$release"
  echo "the server settings break a limit for $sha, nothing started"
  exit 1
fi

images="$(compose "$sha" config --images)"
for image in $images; do
  if [[ "$image" != *@sha256:* && ! "$image" =~ /hub-[a-z0-9-]+:$sha$ ]]; then
    rm -rf "$release"
    echo "image $image is neither pinned by digest nor a hub image tagged $sha, nothing started"
    exit 1
  fi
done

compose "$sha" pull --quiet --ignore-buildable || true
for image in $(grep ":$sha\$" <<<"$images" || true); do
  if ! docker pull -q "$image" >/dev/null 2>&1; then
    rm -rf "$release"
    echo "image $image not available yet, trying again at the next run"
    exit 0
  fi
  digest="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" | grep -m1 "^${image%:*}@" || true)"
  if [ -z "$digest" ]; then
    rm -rf "$release"
    echo "image $image has no registry digest, nothing started"
    exit 1
  fi
  if ! error="$(cosign verify --certificate-identity "$identity" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-github-workflow-trigger push --certificate-github-workflow-sha "$sha" "$digest" 2>&1 >/dev/null)"; then
    rm -rf "$release"
    echo "image $image has no valid signature from ci.yml on main for $sha, nothing started: $(last_line "$error")"
    exit 1
  fi
done
for image in $images; do
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    rm -rf "$release"
    echo "image $image not available yet, trying again at the next run"
    exit 0
  fi
done

if start "$sha" && migrations_done "$sha"; then
  echo "$sha" >"$state/current"
  echo "deployed $sha"
  remove_old "$sha"
  exit 0
fi

stop_migrations "$sha"
outcome="did not start (not a failed health check, not marked failed)"
if failed_health "$sha"; then
  echo "$sha" >>"$state/failed"
  outcome="failed health checks"
else
  last="" tries=0
  [ ! -f "$state/tries" ] || read -r last tries <"$state/tries" || true
  [[ "$last" = "$sha" && "$tries" =~ ^[0-9]$ ]] || tries=0
  tries=$((tries + 1))
  if [ "$tries" -ge 3 ]; then
    tries=0
    echo "$sha" >>"$state/failed"
    outcome="did not start 3 times (not a failed health check), not trying it again"
  fi
  { echo "$sha $tries" >"$state/tries.new" && mv "$state/tries.new" "$state/tries"; } ||
    echo "the try of $sha could not be counted"
fi
rm -rf "$release"
if [ -z "$current" ]; then
  echo "deploy of $sha $outcome, nothing to roll back to"
elif start "$current"; then
  echo "rollback: $sha $outcome, running $current"
else
  echo "rollback: $sha $outcome, rollback to $current failed as well"
fi
exit 1
