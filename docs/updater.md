# The updater

`compose.yml` runs a small second service, `updater`, next to the app. It installs a new release when an admin
asks for one, and puts the old one back if the new one fails. It is built from this repository and published with
every release as `ghcr.io/paulcedrick/openartifactd:<version>-updater`.

## What an update does

| Step | What happens | If it fails |
| ---- | ------------ | ----------- |
| Pull | `docker pull` of the exact version, only from `ghcr.io/paulcedrick/openartifactd`, plus the matching updater image | Stops. Nothing changed. |
| Backup | Checks the backups volume has room, then `pg_dump -Fc` from the `db` container into it. Keeps the last 5 (`KEEP_BACKUPS`). | Stops. Nothing changed. |
| Preflight | Starts the new version beside the running app with `docker compose run`: same settings, no published port. It migrates the database (in one transaction, under a lock) and must answer `/healthz` with its own version. | The container is removed and its log kept. The running app never stopped, and a failed migration changed nothing. |
| Switch | Sets `OA_VERSION` in `.env` to the new version and runs `docker compose up -d app`. A few seconds of downtime. | Goes back (below). |
| Watch | For `WATCH_SECONDS` (60) the app must answer `/healthz` with the new version, ending with three good checks in a row. | Goes back: the old `OA_VERSION` line returns to `.env` and compose starts the old image again. Releases only add to the schema, so it still fits. |

After a good update the updater replaces its own container with the new version's updater, through a short-lived
helper container. Because it only ever changes `OA_VERSION` in `.env`, a later `docker compose up -d` by hand keeps
the version it installed.

"Go back" undoes the last successful update the same way, by restoring the `.env` line from before it.

If the updater itself restarts in the middle, it reads its state file on start: before the switch it ends the job
as failed (nothing changed); after it, it keeps the new version if it's healthy and goes back otherwise.

## How it's locked down

The Docker socket is the price of one-click updates: access to it is root on the host. Coolify, Portainer and
Watchtower make the same trade. To keep it narrow:

- **No published port.** The updater is only on the internal `updates` network, which only the app also joins.
- **A shared secret.** Every request needs a token: `UPDATER_TOKEN`, or by default one derived from
  `SESSION_SECRET`, which the updater reads from `.env` like the app.
- **Only our images, only release versions.** It accepts a plain version (`0.5.1`), never an image name, tag or
  digest, and pulls only `ghcr.io/paulcedrick/openartifactd`.
- **Admins only.** The app only passes on requests from its admins (`ADMIN_USERS`), behind its cross-site check.
- **Every job is recorded** with who asked, each step and the outcome, in `updater-state.json` in the backups
  volume, and in the updater's log (`docker compose logs updater`).

## Its API

Only the app calls it, at `http://updater:8788`, with `Authorization: Bearer <token>`:

- `GET /status`: the running job, the last 20 jobs, the backups, and whether going back is possible.
- `POST /update` with `{"version": "0.5.1", "by": "alice"}`: starts an update (202), or 409 if one is running.
- `POST /go-back` with `{"by": "alice"}`: goes back to the version before the last successful update.

## Settings

All optional, in `.env`: `UPDATER_TOKEN`, `UPDATER_PULL=never` (install only images already on the machine, for
closed networks), `KEEP_BACKUPS`, `WATCH_SECONDS`.

## Without it

Delete the `updater` service from `compose.yml`, and update by hand as in
[self-hosting.md](self-hosting.md#versions-and-upgrading). Platforms without a Docker socket (Railway, Render,
Kubernetes) can't run it; update there the way the platform deploys images.

## Testing it

`./updater-check` (also in CI) builds this checkout as "9.9.8" and "9.9.9" with their updaters, starts 9.9.8 with
this `compose.yml`, updates to 9.9.9 through the API, goes back, and then tries a "9.9.10" that exits at start,
which must fail at preflight with 9.9.8 still running. The unit tests in `test/updater.test.ts` cover the rest:
rollback after the switch, no room for a backup, a missing image, and restarts mid-update.
