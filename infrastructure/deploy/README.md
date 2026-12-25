# Deploys on the server

The server pulls; GitHub never connects to it (ADR 040). Every 5 minutes `hub-deploy` asks the
GitHub API for the newest green CI run of `main`. If that commit is new and not marked failed,
it downloads the commit's `infrastructure/` folder, checks the limits with the server's real
settings (`check-compose.py`), pulls the images CI pushed and checks with `cosign` that each one
was signed by the job `images` of `ci.yml` on `main` for exactly this commit. Only then it starts
the pulled digests and waits for the health checks. If they fail, it starts the last good commit again and never tries the failed one again.

Rollback does not undo database migrations; the rule that keeps this safe is in ADR 040.

## Install (the CEO, as root)

Needs Docker with Compose, `curl`, `python3` and `flock`; Ubuntu ships all but Docker and cosign.

0. Install cosign 3.1.5 from sigstore's GitHub release, checked against its SHA-256:

   ```sh
   curl -fsSLO https://github.com/sigstore/cosign/releases/download/v3.1.5/cosign_3.1.5_amd64.deb
   echo "d87793649f2525dcd7c34edbd3ea00247788d4aa6e1332d62f9f16a072c44c92  cosign_3.1.5_amd64.deb" | sha256sum --check --strict
   dpkg -i cosign_3.1.5_amd64.deb
   ```

1. Copy the reviewed files from this folder:

   ```sh
   install -m 0755 hub-deploy.sh /usr/local/sbin/hub-deploy
   install -m 0644 hub-deploy.service hub-deploy.timer /etc/systemd/system/
   ```

2. Create `/etc/personal-web-hub/hub.env` (`install -d -m 0700 /etc/personal-web-hub`, file
   mode `0600`). It holds every server value and secret; nothing else names them:
   - `HUB_REPOSITORY` — `owner/name` of this repository.
   - `HUB_PROFILES` — Compose profiles to start, separated by spaces, for example
     `core services`; add `llm` only once a model file is in `LLM_MODELS_DIR`.
   - `HUB_HEALTH_TIMEOUT` — seconds to wait for health checks, default `240`; the `llm`
     healthcheck reaches `unhealthy` after about 210 s.
   - `HUB_SETTLE_SECONDS` — seconds between the two looks at the containers after `up`,
     default `5`.
   - `HUB_BIND_ADDRESS` — `127.0.0.1` or the server's Tailscale address; `check-compose.py`
     refuses every other address.
   - every other key of `.env.example`, see `../README.md`. Generate each password with
     `openssl rand -hex 32` straight into the file; never print it.

3. Start: `systemctl daemon-reload && systemctl enable --now hub-deploy.timer`.

The unit sets `HOME` to the state folder and `TUF_ROOT` to `sigstore/` inside it, because
`ProtectHome=yes` makes `/root` read-only and cosign needs a writable cache. A drop-in that set
both by hand is no longer needed: delete its file under `/etc/systemd/system/hub-deploy.service.d/`
and run `systemctl daemon-reload`.

Nothing here touches nginx, PHP, MariaDB or ports 80 and 443: `check-compose.py` refuses a start
that would publish on 80, 443 or any address other than loopback and Tailscale
(`100.64.0.0/10`, `fd7a:115c:a1e0::/48`).

## Images must be public

The server pulls without a token. After the first `images` run of a new service the owner checks
with an anonymous `docker pull` that its package is public, and switches it by hand only if the
pull is refused (`../README.md`, "Checking that a new image is public"). Until the pull works,
`hub-deploy` logs `image … not available yet` and keeps the running commit.

## Running it

- Log: `journalctl -u hub-deploy`. One line per deploy, for example `deployed <sha>` or
  `rollback: <failed sha> failed health checks, running <good sha>`.
- State in `/var/lib/personal-web-hub` (root, `0700`): `current` holds the running commit,
  `failed` the commits never to try again, `releases/<sha>` the running commit's Compose files,
  `sigstore/` cosign's trust cache.
- A commit counts as deployed only when `up --wait` succeeds and every container is then
  `running` and `healthy` (or has no healthcheck), or is a one-shot step (`restart: "no"`) that
  exited 0. Compose sometimes answers success while a service is still `starting`; such a commit
  is rolled back and the running commit's images stay.
- Only failed health checks mark a commit failed: a container `unhealthy`, `restarting` or
  `dead`, or `exited`, with any code for a long-running service and with a non-zero code for a
  one-shot step, or a one-shot step still `running`. The containers are looked at twice, `HUB_SETTLE_SECONDS` apart, and a container
  that restarted in between counts as `restarting`: a crash-looping service without a healthcheck
  is `running` for a moment between its crashes, and Compose answers success for it. Anything else is retried at the next run: a broken unpack, a refused signature,
  a server setting that breaks a limit (fix `hub.env`), a busy port or Docker going away during
  `up`, and a service still `starting` after the timeout, logged as
  `rollback: <sha> did not start (…, not marked failed), …`.
- A one-shot step such as a migration must be a dependency with
  `condition: service_completed_successfully`. Without it `up --wait` fails on the step's exit 0
  and every deploy rolls back.
- A one-shot step is ready only as `exited 0`. Compose sometimes stops waiting for a long step at
  `--wait-timeout` and answers success while it still runs; such a commit fails. So every
  long-running service sets a restart policy (`x-hardening` gives `unless-stopped`): Docker's
  default `no` is what marks a one-shot step. `check-compose.py` refuses a service without an
  explicit `restart:`, and `"no"` for a service that no other service waits for with
  `service_completed_successfully`.
- A one-shot step has no restart policy. A step with any other policy, `on-failure` included,
  counts as a long-running service, so its exit fails the deploy even with 0, also after a
  failed first try: that is intended, a migration runs once.
- Only services of the active profiles (`HUB_PROFILES`) are judged. A stopped container of a
  profile that is switched off, such as `llm` after `docker stop`, stays in the project and is
  not looked at.
- `security refusal: the tarball of <sha> holds an unsafe entry (…)` is not a disk failure: the
  commit itself holds a link or path that points out of the release folder. Nothing starts and
  every run refuses it again until a newer green commit replaces it. Look at that commit.
- `image … has no valid signature from ci.yml on main for <sha>, nothing started: <reason>` ends
  with cosign's own last error line. A reason about identity, workflow SHA or "no matching
  signatures" means the tag in GHCR does not hold what `images` signed: look before you act. A
  network or TUF error means sigstore or GHCR was not reachable, and the next run tries again.
- Every image must be pinned by digest or be a `hub-*` image tagged with the commit, which is
  then signature-checked; any other image (for example `LLAMA_CPP_IMAGE` set to a bare tag in
  `hub.env`) stops the deploy with `… is neither pinned by digest nor a hub image tagged <sha>`.
- Try a failed commit again: delete its line from `failed`; the next run picks it up.
- Exit codes: `0` nothing to do or deployed; `1` anything above that did not deploy.
