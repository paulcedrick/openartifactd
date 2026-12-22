# Configuration

openartifactd reads every setting from the environment. With Docker Compose they live in `.env`
beside `compose.yml`; after a change, run `docker compose up -d`. If a setting is wrong, the app
doesn't start: opening the site shows a page that lists every problem, and `/healthz` answers 503
with the same list (the log has it too). Once it runs, admins find a setup check page in the account
menu that tests each part: the page domain, live editing, storage, sign-in providers, the updater.

[`install.sh`](../install.sh) writes a short `.env` with only what a server needs, and
[`.env.example`](../.env.example) is the same short list to fill in by hand. Everything else has a
default and is listed here.

## Required

| Setting | Example | What it's for |
| ------- | ------- | ------------- |
| `APP_URL` | `https://artifacts.example.com` | Public URL of the app, no trailing slash. Locally: `http://localhost:8787` |
| `CONTENT_HOST` | `pages.example.com` | Where uploaded pages are served. One plain host (any host but the app's, the app's domain is fine) serves every page sealed in an opaque origin, with ordinary DNS and certificates. With `{id}` in it (`{id}.example-content.net`), every page gets its own origin and storage instead, which needs a separate domain, wildcard DNS and a wildcard certificate. [self-hosting.md](self-hosting.md#1-pick-where-pages-go) compares the two. Locally: `{id}-art.localhost:8787` |
| `SESSION_SECRET` | `openssl rand -base64 48` | Long random string. Signs the links to uploaded pages, and the updater's token comes from it |
| `POSTGRES_PASSWORD` | a random string | Password for the bundled Postgres; compose builds `DATABASE_URL` from it. Letters and digits only, since it goes into a URL |
| `DATABASE_URL` | `postgres://user:pass@host:5432/db` | Only when running the app outside compose |
| `MIGRATION_DATABASE_URL` | `postgres://owner:pass@host:5432/db` | Optional. Runs the schema migrations as this user, so the user in `DATABASE_URL` only needs to read and write rows. That user needs `select, insert, update, delete` on the tables and `usage` on the sequences, including ones later migrations add (`alter default privileges`). With a user that doesn't own the tables, the database also keeps each workspace's rows to that workspace (row-level security), on top of the app's own checks; the setup check says so |

No sign-in provider is required. A new server starts with email and password accounts: the first
visitor creates the admin account with a one-time setup code from the log, and the admin invites
everyone else. GitHub and OpenID Connect are optional, alone or together, and can be added later.

## Sign-in

How to register the app with each provider: [self-hosting.md](self-hosting.md#3-sign-in).

**Email and password accounts** (on unless turned off)

| Setting | Default | What it's for |
| ------- | ------- | ------------- |
| `LOCAL_ACCOUNTS` | on | `off`: no email and password sign-in, setup or invites; then GitHub or OIDC must be set up |
| `SETUP_CODE` | made up at start | The first-run setup code, for scripts that deploy the server and want to hand out the link to the admin account: `<APP_URL>/setup?code=<SETUP_CODE>`. At least 16 letters and digits: `openssl rand -hex 16`. It stays out of the log, and does nothing once someone has an account |

While nobody has an account, the app prints a setup code and a link to its log
(`docker compose logs app | grep -A2 First-run`). Whoever opens the link creates the first account,
which is an admin. Admins invite people from the People page: each invite is a one-time link for one
email address, valid 7 days, that you send yourself (nothing is emailed). The People page also makes
password reset links, changes people's roles, and removes people: someone removed is signed out at their next
request, every agent they connected is revoked, their pages stay, and an admin can add them back. If the only admin forgot their password, run
`docker compose exec app bun src/cli.ts reset-link you@example.com` on the server.

**GitHub OAuth app.** Callback URL: `<APP_URL>/auth/github/callback`

| Setting | What it's for |
| ------- | ------------- |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | The OAuth app |
| `GITHUB_ORG` | Active members of these orgs may sign in. Comma-separated |
| `GITHUB_USERS` | These logins may sign in, org or not. Comma-separated. Set this, `GITHUB_ORG`, or both |
| `GITHUB_OAUTH_BASE`, `GITHUB_API_BASE` | GitHub Enterprise Server, e.g. `https://github.example.com` and `https://github.example.com/api/v3` |

**OpenID Connect** (Google, Microsoft Entra, Okta, Auth0, Keycloak, Authentik…). Redirect URI: `<APP_URL>/auth/oidc/callback`

| Setting | Default | What it's for |
| ------- | ------- | ------------- |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | | The client. The issuer must match the provider's discovery document exactly |
| `OIDC_NAME` | `single sign-on` | Button label: "Sign in with …" |
| `OIDC_ALLOWED_DOMAINS` | | Verified emails at these domains may sign in. Comma-separated |
| `OIDC_ALLOWED_EMAILS` | | These verified emails may sign in. Comma-separated |
| `OIDC_ALLOW_ANY_USER` | | `true`: anyone the provider lets through, when you limit access in the provider itself. Set this or one of the two above |
| `OIDC_SCOPES` | `openid email profile` | |

## The server

| Setting | Default | What it's for |
| ------- | ------- | ------------- |
| `SITE_NAME` | `openartifactd` | Name shown in the UI and told to agents |
| `HOUSE_STYLE` | | Your design rules, added to the guide agents read before they publish ([below](#house-style)). One line; `\n` starts a new line |
| `HOUSE_STYLE_FILE` | | A Markdown file with the house style instead, for longer rules. Mount it into the app container |
| `ADMIN_USERS` | the first person who signed in | More admins, who may invite people, see the setup check and update the server: logins or emails, comma-separated. `github:<login>`, `oidc:<login>` or `local:<email>` for one provider only. The account made at first-run setup and people invited as admins are admins either way. The people it names are also the server's superadmins, who see every workspace and person in the Server area; without it, every admin is |
| `WORKSPACES` | `one` | `many`: people make their own workspaces and switch between them ([below](#workspaces)). With `one`, everyone shares one workspace and nothing about workspaces shows |
| `MAX_UPLOAD_MB` | `10` | Largest upload per version |
| `PORT` | `8787` | Port the app listens on inside its container |
| `DEV_LOGIN` | | `true`: a "Dev sign-in" button for trying it out. Refused unless `APP_URL` is `http://localhost` |
| `COMPOSE_PROFILES` | | Read by Docker Compose, not the app. `proxy` starts the bundled Caddy, which gets HTTPS certificates for `APP_URL` and `CONTENT_HOST` (one host for pages only). Needs ports 80 and 443 |

### House style

The MCP server has a `guide` tool that agents are told to read before their first page: which visual fits the
content (flowchart, comparison, timeline, cause chain), TL;DR first, diagrams over paragraphs, layout and type,
a neutral colour palette, rules for tools and dashboards, and checking the page in a browser before publishing. It names no brand. Set `HOUSE_STYLE` to add your
own, and it takes precedence over the defaults:

```bash
HOUSE_STYLE="Brand: Acme. Accent #0F766E (teal), tint #CCFBF1, ink #111827. Put 'Acme' in the page footer.\n- Headings in Inter if installed, else the system font."
```

Agents read it at the end of the guide's design topic. Name colours by hex, say what each is for, and keep it
short: the guide carries at most 8,000 characters of it.

### Workspaces

Every page, project, agent and invite belongs to a workspace. A server starts with one, and with the default
`WORKSPACES=one` that is all anyone sees. With `WORKSPACES=many`:

- Someone signing in for the first time, with no invite, is asked to name a workspace and owns it.
- The header gets a switcher listing the workspaces you're in, with New workspace and Workspace settings, where
  owners and admins rename it and change its address.
- An invite to someone who already has an account adds the workspace to that account when they open the link
  signed in as that person.
- An agent signs in to one workspace: the sign-in page asks which one when you're in several. Agent names only
  need to be unique inside a workspace.
- Owners delete a workspace, with everything in it, from Workspace settings. Workspace 1 can't be deleted.
- Opening a page link from another of your workspaces switches you to that workspace. Pages, projects, agents,
  people and search never show anything from a workspace you're not in.

The everyone-in-one-workspace server you have today is workspace 1, so turning `many` on later keeps everything
where it is. Going back to `one` hides the switcher, and everyone keeps
working in the workspace they were last in, so do it only while everyone works in workspace 1.

## Storage

| Setting | Default | What it's for |
| ------- | ------- | ------------- |
| `STORAGE` | `fs` | `fs` (a folder), `s3` (any S3-compatible bucket) or `r2` (Cloudflare R2 shorthand) |
| `FS_STORAGE_DIR` | `./data/files` | The folder, for `fs`. Compose puts it on the `files` volume |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | region `auto` | For `s3`. Keep the bucket private: the app serves the files itself |
| `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | | For `r2` |

## Versions and updates

How these fit together: [self-hosting.md](self-hosting.md#versions-and-upgrading) and [updater.md](updater.md).

| Setting | Default | What it's for |
| ------- | ------- | ------------- |
| `OA_VERSION` | `stable` | Which release image compose runs: `stable` (every release), a minor line like `0.6` (patches only), an exact version like `0.6.0`, or `edge` (every change on main). The updater rewrites it |
| `OA_CHANNEL` | `OA_VERSION` | Which new releases admins are told about, if not the same as `OA_VERSION`: `stable` or a minor line |
| `UPDATE_CHECK` | on | `off`: never look for new releases, e.g. on a closed network. Otherwise the app checks GHCR once a day |
| `UPDATER_URL` | `http://updater:8788` | Where the app finds the updater. `off`: no updater, update by hand |
| `UPDATE_COMMAND` | | For servers without the updater: the command that updates this one, e.g. `fly deploy`. The Updates page and the setup check show it to admins instead of the Update button; the app never runs it. Turns the updater off unless `UPDATER_URL` is set |
| `UPDATER_TOKEN` | from `SESSION_SECRET` | The secret the app and the updater share. Leave it empty |
| `UPDATER_PULL` | | `never`: only install images already on this machine (closed networks) |
| `KEEP_BACKUPS` | `5` | Database backups the updater keeps in the `backups` volume |
| `WATCH_SECONDS` | `60` | How long a new version must stay healthy before an update counts |
