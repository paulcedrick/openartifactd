# Self-hosting openartifactd

openartifactd is one Bun process plus Postgres. The part that takes some care is the
domains: uploaded pages run real JavaScript, so they're served from a host of their own, never
the app's. The simplest setup is two ordinary DNS records and the bundled Caddy for HTTPS.

Just trying it? `compose.trial.yml` runs it on your own computer with a dev sign-in and no
domains at all: see the [quick start](../README.md#quick-start).

## The short way

On a server with Docker and Docker Compose v2 (amd64 or arm64):

```bash
curl -fsSL https://github.com/paulcedrick/openartifactd/releases/latest/download/install.sh | sh
```

It makes an `openartifactd` folder, downloads the release's `compose.yml` and `Caddyfile` into it,
asks for the app's address and where pages go (section 1), how to get HTTPS (section 2) and how
people sign in (section 3: email and password needs no setup), writes a short `.env` with a random
`SESSION_SECRET` and database password, starts the app, Postgres, the updater and (if you picked it)
Caddy, and waits for `/healthz` to answer. If the app doesn't come up, it prints the log lines that
say which setting is wrong. When it's up, it prints a one-time link where you create the admin
account. Running it again in the same folder keeps the `.env` it wrote.

What's left after that is two DNS records. For automation, give the answers as environment
variables instead (`APP_DOMAIN`, `PAGES_HOST` or `PAGES_DOMAIN`, `OA_PROXY=caddy` or `own`,
then `GITHUB_CLIENT_ID`… or `OIDC_ISSUER`…; the top of [install.sh](../install.sh) lists them),
and `OA_DIR` or `OA_RELEASE` to pick the folder or a release.

```
            DNS: two ordinary A records            one server, docker compose
 artifacts.example.com ─┐                ┌──────────────────────────────────────────┐
                        ├──▶ :80 / :443 ─▶│ proxy (Caddy, automatic HTTPS)           │
 pages.example.com ─────┘                │     │ keeps the Host header              │
                                         │     ▼                                    │
                                         │ app :8787 ── Host = APP_URL?    → UI, API, MCP
                                         │          └─ Host = CONTENT_HOST → page files only
                                         │ db (Postgres) · updater                  │
                                         └──────────────────────────────────────────┘
```

Already run a reverse proxy, or a platform such as Coolify, Dokploy or Portainer? Pick "my own"
for HTTPS, and see [platforms.md](platforms.md).

The sections below explain each part, and how to do it all by hand.

## 1. Pick where pages go

| Setting | Example | What it's for |
| ------- | ------- | ------------- |
| `APP_URL` | `https://artifacts.example.com` | The UI, API, MCP server and sign-in |
| `CONTENT_HOST` | `pages.example.com` | Uploaded pages, and nothing else |

`CONTENT_HOST` comes in two shapes. Pick one:

| | One host for all pages | A subdomain per page |
| --- | --- | --- |
| `CONTENT_HOST` | `pages.example.com` | `{id}.example-content.net` |
| DNS | Two ordinary records | One record, plus a wildcard (`*.example-content.net`) |
| Certificate | Two ordinary ones (the bundled Caddy gets them) | A wildcard one: DNS challenge or a CDN |
| Domains | Pages may share the app's domain | Pages need a second domain |
| Each page | Runs sealed: an opaque origin, nothing kept between visits | Its own origin, with its own storage |
| Use it when | You want the simple setup. Most teams | Pages must keep `localStorage` or use web workers |

### How pages are kept apart from the app and from each other

Pages are written by people and agents, and an agent can be tricked into publishing a hostile
page, so a page is treated as untrusted code either way.

**One host.** Every page is served with `Content-Security-Policy: sandbox allow-scripts …`
(without `allow-same-origin`), and the viewer's frame says the same. The browser gives each page
an opaque origin, also when it's opened in a tab of its own, so a page:

- can't read or change another page, or anything another page saved;
- can't read, set or send the app's cookies: its requests count as cross-site, so the browser
  leaves `SameSite` cookies off even when pages share the app's domain;
- can't register a service worker, so it can't take over the pages host;
- still loads its own files, scripts, styles, images and modules, and fetches its own data.

Browser storage (`localStorage`, `sessionStorage`, cookies) is what a sealed page gives up. So
that pages which touch it keep working, the app adds a few lines to each page a browser opens,
which stand in for that storage until the page is closed. Agents downloading the files get them
exactly as published. Web workers loaded from a file don't run; inline (blob) workers do.

`CONTENT_HOST` may be a subdomain of the app's domain (`pages.example.com` next to
`artifacts.example.com`), but not the app's own host: a browser that ignored the sandbox would
then run the page as the app.

**A subdomain per page.** Each page is its own origin, so it keeps the sandbox's
`allow-same-origin` and its storage. Then `CONTENT_HOST` must be on a **different registrable
domain** from `APP_URL` (the app refuses to start otherwise), so a page can't set cookies the app
would read. Keep `{id}` a single label directly under a domain you control, as in
`{id}.example-content.net` or `{id}-art.example-content.net`, so one wildcard certificate
(`*.example-content.net`) covers every page.

**Both ways**, the app's cookies are `__Host-` cookies over HTTPS, which a sibling subdomain
can't plant or replace, and the app ignores its session cookie on requests another site's page
sent in the background (it checks `Sec-Fetch-Site` and `Sec-Fetch-Mode`). Don't host anything
else that signs people in on the pages host.

## 2. DNS and HTTPS

The proxy in front of openartifactd must pass the original `Host` header through, because that's
how the app tells the two kinds of request apart. Docs are edited live over a WebSocket on the
app's host (`/collab/<id>`), so the proxy must also pass WebSocket upgrades through. Caddy,
Traefik and Cloudflare do both by default; with nginx, add `proxy_http_version 1.1` and the
`Upgrade` and `Connection` headers.

### One host for pages, with the bundled Caddy

Point both names at your server with ordinary A (and AAAA) records, then turn on the `proxy`
profile, which `install.sh` does when you pick it:

```bash
echo COMPOSE_PROFILES=proxy >> .env      # next to compose.yml and the Caddyfile
docker compose up -d
```

Caddy reads `APP_URL` and `CONTENT_HOST` from `.env` and gets a certificate for each from
Let's Encrypt on its own, once DNS points at the server and ports 80 and 443 reach it. If the app
doesn't open over HTTPS, `docker compose logs proxy` says why (usually DNS that doesn't point here
yet, or a firewall). Certificates are kept in the `caddy-data` volume. To use your own proxy later,
remove the `COMPOSE_PROFILES` line and `docker compose up -d --remove-orphans`.

### One host for pages, with your own proxy

Send both hosts to `127.0.0.1:8787`, keeping the `Host` header. Any proxy works, with ordinary
certificates. Caddy, for example:

```
artifacts.example.com, pages.example.com {
	reverse_proxy localhost:8787
}
```

Coolify, Dokploy, Portainer and Cloudflare Tunnel: [platforms.md](platforms.md).

### A subdomain per page

Point `artifacts.example.com` and `*.example-content.net` at your server. Wildcard certificates
need a DNS challenge (or a CDN that issues them for you), so the bundled Caddy doesn't do this
setup. Three common ones:

**Caddy** with a [DNS provider module](https://caddyserver.com/docs/modules/) (this example uses
Cloudflare's; build Caddy with it via `xcaddy` or download a build that includes it):

```
artifacts.example.com {
	reverse_proxy localhost:8787
}

*.example-content.net {
	tls {
		dns cloudflare {env.CF_API_TOKEN}
	}
	reverse_proxy localhost:8787
}
```

**Cloudflare proxy.** Add a proxied (orange cloud) wildcard record `*.example-content.net`.
Cloudflare's free certificate covers one level of subdomain, so `{id}.example-content.net`
works with nothing more to set up. Use SSL mode "Full" and terminate TLS on your server with
any certificate for the origin.

**Traefik v3**, with a certificate resolver that uses a DNS challenge, as labels on the `app`
service:

```yaml
labels:
  - traefik.enable=true
  - traefik.http.routers.oa-app.rule=Host(`artifacts.example.com`)
  - traefik.http.routers.oa-app.tls.certresolver=dns
  - traefik.http.routers.oa-content.rule=HostRegexp(`^[a-z0-9]+\.example-content\.net$`)
  - traefik.http.routers.oa-content.tls.certresolver=dns
  - traefik.http.routers.oa-content.tls.domains[0].main=*.example-content.net
  - traefik.http.services.oa.loadbalancer.server.port=8787
```

### Switching later

Changing `CONTENT_HOST` from one shape to the other only changes where pages are served: links
to pages (`<APP_URL>/a/<id>`) keep working, because the viewer signs a fresh page address each
time. Pages that kept data in `localStorage` on their own subdomain lose it when they move to the
single host.

## 3. Sign-in

Nothing to set up to start. A new server has email and password accounts: open the site, create the
admin account with the setup code from the log, then invite people from **People** in the account
menu. Each invite is a one-time link for one email address that you send yourself; nothing is
emailed, so the server needs no mail setup. `LOCAL_ACCOUNTS=off` turns these accounts off, for
teams that want everyone on GitHub or single sign-on.

GitHub and OpenID Connect are optional, alone, together or beside email and password accounts. The
setup check page (account menu, admins) shows the exact callback URL to register and tests the
client ID and secret once they're set.

**GitHub.** Create an OAuth App (in your org's settings, or your own) with the callback URL
`<APP_URL>/auth/github/callback`, then set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and who
may sign in:

- `GITHUB_ORG=acme`: active members of the org (several, comma-separated). The app asks for
  the `read:org` scope so it can see private memberships. If the org restricts third-party
  apps, an org owner approves the app once.
- `GITHUB_USERS=alice,bob`: these logins, org or not. Enough for a personal server.

The app also asks for the `user:email` scope. When GitHub has verified someone's primary address and
an email and password account here has it, they sign in to that account instead of getting a second
one. OpenID Connect does the same with a verified `email` claim.

For GitHub Enterprise Server, also set `GITHUB_OAUTH_BASE` and `GITHUB_API_BASE`.

**OpenID Connect** (Google, Microsoft Entra, Okta, Auth0, Keycloak, Authentik, …). Register a
web application with the redirect URI `<APP_URL>/auth/oidc/callback`, then set
`OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `OIDC_NAME` (the button label), and
who may sign in:

- `OIDC_ALLOWED_DOMAINS=example.com` and/or `OIDC_ALLOWED_EMAILS=alice@example.com`: checked
  against the email in the userinfo response, which must have `email_verified: true`.
- `OIDC_ALLOW_ANY_USER=true`: anyone your provider lets through. Use this when you limit access
  in the provider itself (for example "assignment required" on a Microsoft Entra app, or
  application access rules in Okta or Keycloak), and for providers that don't send
  `email_verified`, Microsoft Entra among them.

The issuer must match the `issuer` in the provider's discovery document exactly, so use a
tenant-specific issuer for Microsoft Entra (`https://login.microsoftonline.com/<tenant id>/v2.0`),
not `common`. Sign-in uses the authorization code flow with PKCE.

## 4. Storage

- `STORAGE=fs` (the default) keeps files in `FS_STORAGE_DIR`. The compose file puts them on
  the `files` volume.
- `STORAGE=s3` uses any S3-compatible bucket: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. Keep the bucket private; openartifactd serves
  the files itself.
- `STORAGE=r2` is a shorthand for Cloudflare R2: `R2_ACCOUNT_ID`, `R2_BUCKET`,
  `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.

## 5. Run it

`install.sh` does this part. By hand: every release has `compose.yml`, `Caddyfile` and `env.example`
attached. In an empty folder:

```bash
curl -fsSLO https://github.com/paulcedrick/openartifactd/releases/latest/download/compose.yml
curl -fsSLO https://github.com/paulcedrick/openartifactd/releases/latest/download/Caddyfile
curl -fsSL https://github.com/paulcedrick/openartifactd/releases/latest/download/env.example -o .env
# fill in .env: APP_URL, CONTENT_HOST, SESSION_SECRET and POSTGRES_PASSWORD
docker compose up -d
```

`.env` only needs the settings in it; [configuration.md](configuration.md) lists the rest with
their defaults. In a clone of this repository, `cp .env.example .env` is the same file, and
`docker compose up -d --build` builds the image from your checkout instead of pulling it.

Compose pulls the release image from `ghcr.io/paulcedrick/openartifactd` (amd64 and arm64). The app
listens on `127.0.0.1:8787` for your proxy (or the bundled Caddy, which reaches it inside compose).
Check `<APP_URL>/healthz` (it answers `{"status":"ok","version":"…","schema":…}`), then create the
admin account: the log has a link with a one-time setup code.

```bash
docker compose logs app | grep -A2 First-run
#   Open https://artifacts.example.com/setup?code=K4UX-CW2B-CNAE
```

A script that deploys the server can choose the code itself with `SETUP_CODE`
([configuration.md](configuration.md#sign-in)), and so knows the link without reading the log.

If a setting is wrong, the site shows a page listing what to fix instead of starting (and
`/healthz` answers 503). Once you're in, **Setup check** in the account menu tests the page domain,
live editing, storage, sign-in and the updater from your browser. With GitHub or OIDC set up, the
first person to sign in with it can be the admin instead. Then connect your first agent: MCP clients sign in through the browser with no key
([README](../README.md#connect-an-agent)), and scripts use a key from `<APP_URL>/settings/keys`.
The account menu also shows the version you're running.

## Versions and upgrading

Every release is a git tag (`v0.5.1`) with release notes on GitHub, and an image with several tags.
`OA_VERSION` in `.env` chooses which one your server follows:

| `OA_VERSION` | You get |
| ------------ | ------- |
| `stable` (default) | Every release |
| `0.5` | Patches to 0.5 only. Until 1.0, a new minor version may need you to change something, so this is the careful choice |
| `0.5.1` | Exactly that release, until you change it |
| `edge` | Every change merged to `main`. For trying things out, not for a server people rely on |

The `updater` service in `compose.yml` installs releases for you when an admin asks: it backs up the
database, tries the new version beside the running one, switches, and goes back if the new version isn't
healthy. How it works and how it's locked down: [updater.md](updater.md).

To upgrade by hand instead, read the release notes, then:

```bash
docker compose pull app && docker compose up -d app
```

The new version migrates the database when it starts: each change runs once, all of them in one
transaction, so a failed upgrade leaves the database as it was. Releases only add to the schema, so if
something is wrong you can go back to the version you had by setting `OA_VERSION` to it and running the
same command. `/healthz` reports the version and the schema (`{"status":"ok","version":"0.2.0","schema":1}`).
How migrations are written is in [migrations.md](migrations.md).

### Upgrading from 0.1.0 (once)

0.2.0 adds the `updater` service to `compose.yml`, so a server set up with 0.1.0 needs the new file once. In the
folder with your `compose.yml` and `.env`:

```bash
git fetch --tags && git checkout v0.2.0      # in a clone of this repository
# or: curl -fsSLO https://raw.githubusercontent.com/paulcedrick/openartifactd/v0.2.0/compose.yml
docker compose pull && docker compose up -d
```

If `.env` pins `OA_VERSION=0.1.0`, set it to `0.2.0` (or remove it to follow stable) first. The app migrates the
database on start, and the updater starts beside it. From then on, admins update from **Updates** in the app.

### Admins and update notices

Once a day the app asks GitHub's container registry which releases exist on its channel, and when there's a
newer one, admins see it in the top bar. It opens **Updates** (`/settings/updates`, also in the account menu), with
the release notes and an Update button that hands the install to the updater. Nothing is downloaded or installed
until an admin presses it. Admins can also read the check's result at `GET /api/updates` while signed in.

- **Admins** are the account made at first-run setup, people invited as admins, and the people in `ADMIN_USERS`:
  logins or emails, comma-separated. A plain login matches on any sign-in provider; write `github:alice` or
  `oidc:alice` to match one provider only, which matters when both are set up. Without `ADMIN_USERS`, the first
  person who ever signed in is an admin too. Making someone an admin or a member on the People page changes this
  too, except for the people `ADMIN_USERS` (or the first-person rule) makes admins: change the setting for them.
- **Members** publish and read pages and connect agents. They can revoke the agents they connected; admins can
  revoke any agent.
- **Channel**: `OA_CHANNEL` if set, otherwise `OA_VERSION`. `stable` (also used for an exact version such as
  `0.5.1`) offers every release; a minor line such as `0.5` offers its patches only; `edge` isn't checked.
- **Turning it off**: `UPDATE_CHECK=off`, for servers that can't or shouldn't reach `ghcr.io` and `api.github.com`.
  Development builds (a version ending in `-dev`) never check.

## Backups

Back up Postgres (`pg_dump`) and the files: the `files` volume or your bucket.

Search uses Postgres's `pg_trgm` extension for its index. The official Postgres images include it, and the app
creates it at start. On a managed database without it, search still works, only without the index (the migration
leaves a notice in the Postgres log).

The updater also takes a `pg_dump -Fc` before every update and keeps the last 5 in the `backups` volume. To
restore one: stop the app, then `docker compose exec -T db pg_restore -U openartifactd -d openartifactd --clean
--if-exists < the-file.dump` (copy it out of the volume first), and start the version named in the file.

## Moving to another server

**Export and import** (in the account menu, for a workspace's owners and admins) moves pages, docs and decks to
another openartifactd server, or into another workspace on the same one. Nothing on the old server changes.

1. On the old server, press **Download export**. You get one file, `openartifactd-<workspace>-<date>.ndjson.gz`:
   every artifact with all its versions, files, notes and dates, its project and tags, doc images and comments, and
   slide comments.
2. On the new server, pick the file under **Import** and press **Import**. The page reads the file in the browser
   and sends one version at a time, so no request is bigger than one publish (`MAX_UPLOAD_MB`).

Artifacts keep their ids, so `/a/<id>` links work on the new server, unless an id is taken there; then the import
gives it a new one and lists it. Agents keep their names as revoked keys: connect them again to publish on the new
server. Versions published by a person are matched to a member of the workspace with the same email, then login.

An import stopped halfway (a closed tab, a limit reached) carries on when you import the same file again: what is
already there is skipped. API keys, people and invites don't move; invite people again on the new server.
