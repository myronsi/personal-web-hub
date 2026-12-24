# Deploys on the server

The server pulls; GitHub never connects to it (ADR 040). Every 5 minutes `hub-deploy` asks the
GitHub API for the newest green CI run of `main`. If that commit is new and not marked failed,
it downloads the commit's `infrastructure/` folder, checks the limits with the server's real
settings (`check-compose.py`), pulls the images CI pushed, starts them and waits for the health
checks. If they fail, it starts the last good commit again and never tries the failed one again.

Rollback does not undo database migrations; the rule that keeps this safe is in ADR 040.

## Install (the CEO, as root)

Needs Docker with Compose, `curl`, `python3` and `flock`; Ubuntu ships all but Docker.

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
   - `HUB_HEALTH_TIMEOUT` — seconds to wait for health checks, default `180`.
   - `HUB_BIND_ADDRESS` — `127.0.0.1` or the server's Tailscale address, never `0.0.0.0`.
   - every other key of `.env.example`, see `../README.md`. Generate each password with
     `openssl rand -hex 32` straight into the file; never print it.

3. Start: `systemctl daemon-reload && systemctl enable --now hub-deploy.timer`.

Nothing here touches nginx, PHP, MariaDB or ports 80 and 443: `check-compose.py` refuses a start
that would publish on 80, 443 or every address.

## Images must be public

GitHub creates each new package as private. The server pulls without a token, so after the first
`images` run of a new service the owner makes its package public once, as described in
`../README.md`, "Making a new image public". Until then `hub-deploy` logs `image … not available
yet` and keeps the running commit.

## Running it

- Log: `journalctl -u hub-deploy`. One line per deploy, for example `deployed <sha>` or
  `rollback: <failed sha> failed health checks, running <good sha>`.
- State in `/var/lib/personal-web-hub` (root, `0700`): `current` holds the running commit,
  `failed` the commits never to try again, `releases/<sha>` the running commit's Compose files.
- Try a failed commit again: delete its line from `failed`; the next run picks it up.
- Exit codes: `0` nothing to do or deployed; `1` a failed deploy, a rollback, or a server
  setting that breaks a limit (the commit is not marked failed then; fix `hub.env`).
