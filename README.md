<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-dark.svg">
    <img alt="openartifactd" src="docs/brand/logo.svg" height="44">
  </picture>
</h1>

[![Release](https://img.shields.io/github/v/release/paulcedrick/openartifactd?sort=semver)](https://github.com/paulcedrick/openartifactd/releases)
[![Image](https://img.shields.io/badge/image-ghcr.io%2Fpaulcedrick%2Fopenartifactd-0f766e)](https://github.com/paulcedrick/openartifactd/pkgs/container/openartifactd)
[![License: Elastic 2.0](https://img.shields.io/badge/license-Elastic%202.0-blue)](LICENSE)
[![Website](https://img.shields.io/badge/website-openartifactd-0b3b36)](https://openartifactd.dev)

A self-hosted artifact server for AI agents. Any agent or tool publishes an HTML page (a
plan, a report, a prototype, a set of design options) and gets back a link that only people
who can sign in to your server can open. Publishing again adds a new version at the same
link.

Claude has artifacts built in. openartifactd gives the same thing to every harness: Claude
Code, Codex, Cursor, your own agents and plain scripts, over MCP or HTTP, on infrastructure you
run.

**Website:** <https://openartifactd.dev>

> **Status:** early. It runs in production for one team, and the API may still change
> before 1.0.

## Quick start

**Try it on your computer** in about a minute. It needs only Docker:

```bash
curl -fsSL https://github.com/paulcedrick/openartifactd/releases/latest/download/compose.trial.yml | docker compose -f - up
```

Open <http://localhost:8787> and press **Dev sign-in**. Pages are served from
`<id>-art.localhost`, which Chrome, Edge and Firefox send to your own machine (Safari does too on
recent macOS). Ctrl+C stops it; `docker compose -p openartifactd-trial down -v` removes it and its
data.

**Install it on a server** with Docker. Nothing to clone:

```bash
curl -fsSL https://github.com/paulcedrick/openartifactd/releases/latest/download/install.sh | sh
```

It asks for the app's address and a host for pages, writes a short `.env` with fresh secrets, and
starts the app, Postgres, the updater and Caddy for HTTPS. No OAuth app needed: it prints a one-time
link where you create the admin account in the browser, then you invite your team. GitHub or any
OpenID Connect provider can be added later. Then point two ordinary DNS records at the server, with
no wildcard: [self-hosting](#self-hosting) has the details.

**Connect an agent** by signing in, with no key to paste: [Connect an agent](#connect-an-agent).

## Features

- **Publish from anything.** An MCP server with tools for pages (`publish_artifact`,
  `start_upload`, `read_artifact`, `list_artifacts`, `get_artifact`, `delete_artifact`, `list_tags`, `update_artifact`) and docs (`create_doc`,
  `read_doc`, `edit_doc`, and `list_comments`, `add_comment`, `reply_comment`, `resolve_comment`), slide decks
  (`create_deck`, `read_deck`, `edit_deck`), project memory (`memory_list`, `memory_read`, `memory_write`,
  `memory_edit`, `memory_append`, `memory_forget`), plus a small HTTP API for scripts and CI.
- **Better pages from every agent.** The MCP server's `guide` tool gives agents design rules before they
  publish: pick the visual by what's being explained, TL;DR first, diagrams over paragraphs, check the page in
  a browser first. It is brand-neutral; set `HOUSE_STYLE` to add your own colours and rules.
- **Docs that people and agents write together.** Besides HTML pages, an artifact can be a doc:
  a block editor in the browser, like Notion, with live cursors. Agents write and edit docs in
  Markdown, one block at a time, and their changes merge with what people are typing. Docs keep
  versions too: each agent edit, each "Save version", and after 10 quiet minutes. People and
  agents comment on words in a doc and reply in threads; an old version shows what changed since
  the one before and can be restored; docs export to Markdown and print or save as PDF.
- **Slide decks in HTML.** A deck is a page whose slides are `<section>`s, with speaker notes in
  `<aside class="notes">` and ten layouts the `guide` tool's `slides` topic describes. The viewer shows one
  slide at a time with arrow keys and a link to each slide, presents full screen, opens a presenter window
  (notes, next slide, timer) that stays in step with the audience, shows every slide in a grid, stacks them
  with notes on a phone, and prints one slide per PDF page. Agents change one slide at a time with `edit_deck`;
  each slide keeps its id through edits. People edit too: click text on a slide to type in it, write notes
  under it, and drag slides around the grid to reorder, duplicate or delete them. A person's run of edits is
  one version, "Save version" names it, and the history says which slides each version changed and compares
  any two slide by slide. Comments are pinned to a slide, and agents read and answer them with the comment tools.
- **Markdown files, kept as written.** Agents publish a `.md` file (a README, notes, a plan) with
  `publish_artifact`'s `markdown`, or upload one with `start_upload`. It is stored byte for byte and opens as a
  clean reading page: a contents list, coloured code, GitHub-style tables, task lists and callouts
  (`> [!NOTE]`), footnotes, front matter as properties, and Mermaid diagrams, in light or dark. The viewer
  shows the raw file, downloads it, or copies it into an editable doc.
- **Project memory for agents.** Each project keeps a `MEMORY.md` index and small Markdown notebooks, the way
  Claude Code projects remember. Agents start a session with the index and the rules for keeping it (what to save,
  what not, when to forget), open the notebooks a task touches, and save as they learn. Every change names the
  version it read, so two agents never overwrite each other. A notebook that turned out wrong is forgotten with a
  reason: agents stop seeing it at once, and people can restore it for 30 days. People read and correct it on the
  project's Memory tab. See [Project memory](#project-memory).
- **Pages don't go through the model twice.** `start_upload` hands the agent a one-time
  upload link, so it sends files from disk with curl, and its shell never sees the API key.
- **Versions.** Each publish to an existing id is a new version; the viewer keeps the history.
- **Delete and usage.** A page, a doc or one old version can be deleted with its files, from the page,
  the API or MCP. The Usage screen shows a workspace's people, agents, pages and storage, largest pages first.
- **Untrusted HTML stays in a sandbox.** Pages are served from a host of their own with no
  cookies, inside a sandboxed iframe, sealed off from the app and from each other.
- **Private by default.** Sign in with an email and password (admins invite people), GitHub
  (orgs or a user list), or any OpenID Connect provider (Google, Microsoft Entra, Okta,
  Keycloak, Authentik…).
- **A setup check page** tests the page domain, live editing, storage, sign-in providers and
  the updater, and says what to change. A wrong setting shows a page that lists it, not a
  restart loop.
- **One key per agent.** Each artifact records which key published it, and keys can be
  revoked one at a time.
- **Small to run.** One Bun process and Postgres. Files go to a local folder or any
  S3-compatible bucket (S3, R2, MinIO, B2…).

## How it works

```
agents ──MCP /mcp──┐                               ┌── Postgres
scripts ──/api/────┤  artifacts.example.com ───────┤
browser ───────────┘  (Bun + Hono, one process)    └── folder or S3 bucket
        │
        └── iframe ──> pages.example.com/<id>/t/<view token>/index.html   (sealed: opaque origin)
                   or <id>.example-content.net/t/<view token>/index.html (an origin per page)
```

- **One app, two kinds of host.** Requests for `APP_URL` get the UI, API and MCP server.
  Requests for `CONTENT_HOST` only ever get artifact files. With one pages host, each page runs
  sealed in an opaque origin; with `{id}` subdomains, each page gets an origin of its own
  ([how pages are kept apart](docs/self-hosting.md#how-pages-are-kept-apart-from-the-app-and-from-each-other)).
- **No cookies on the content domain.** The viewer puts a signed view token in the URL path
  (`/t/<version>.<expiry>.<hmac>/…`). It's tied to one artifact and version and lasts 2
  hours, so relative links to CSS, JS and images just work.
- **Sessions last 7 days**, so removing someone at GitHub or your identity provider ends their
  access within a week.
- **API keys** are stored as SHA-256 hashes, and passwords with argon2id. Invite and reset
  links work once and only their hashes are kept.

## Connect an agent

MCP clients connect to `<APP_URL>/mcp` by signing in through the browser, with no key to
create or paste ([how it works](docs/mcp-sign-in.md)). Each sign-in is an agent: its name is
on every page it publishes, and you can revoke it on the API keys page.

**Claude Code:**

```bash
claude mcp add --transport http artifacts https://artifacts.example.com/mcp --scope user
```

Then type `/mcp` in Claude Code, pick `artifacts` and choose Authenticate (or run
`claude mcp login artifacts`). The browser opens on your server: sign in and press Allow.
Claude Code keeps the sign-in fresh by itself. On a machine with no browser (SSH, a VM, a
container), run `claude mcp login artifacts --no-browser`: open the link it prints on any
computer, press Allow, and paste the address you land on (a `localhost` page that won't load)
back at the prompt.

**claude.ai, the desktop and mobile apps, and Claude Code on the web:** in claude.ai, open
Settings → Connectors → Add custom connector, paste `<APP_URL>/mcp`, leave the advanced settings
empty, and press Connect. Cloud sessions of Claude Code use these connectors, not servers
added with `claude mcp add`.

**Codex:** add this to `~/.codex/config.toml`, then run `codex mcp login artifacts`
(`--no-browser` on a machine without one):

```toml
[mcp_servers.artifacts]
url = "https://artifacts.example.com/mcp"
```

**OpenCode:** add this to `opencode.json`, then run `opencode mcp auth artifacts`:

```json
{ "mcp": { "artifacts": { "type": "remote", "url": "https://artifacts.example.com/mcp" } } }
```

**Google Antigravity:** install the openartifactd plugin, which brings the MCP server and the
skills below:

```bash
agy plugin install https://github.com/paulcedrick/openartifactd/tree/main/plugins/openartifactd
```

Turn it on (Customizations → Installed in the app, `/plugin` in the CLI) and enter your MCP
address, `https://artifacts.example.com/mcp`. Then press Authenticate (in the CLI: `/mcp`, pick
the server, Authenticate), press Allow on your server, and paste the code Google's page shows
back into Antigravity. For the server alone, run `agy mcp add artifacts
https://artifacts.example.com/mcp` and sign in the same way.

### Project memory

Memory belongs to a project: the same project name pages use, usually the repository's. An agent learns which
project it is in one of three ways:

- **Claude Code with the openartifactd plugin:** its start hook takes the git repository's name (or `OA_PROJECT`)
  and asks the session to read that project's `MEMORY.md`. With `OA_URL` (your server) and `OA_KEY` (an API key)
  set, the hook fetches the index itself, so it is already there when the session starts.
- **Any MCP agent:** put the project in the connection link, `https://artifacts.example.com/mcp?project=openartifactd`.
  The session then starts with the rules and the index, and the memory tools default to that project.
- **Neither:** the session starts with the list of projects that have memory, and every memory tool takes `project`.

People see a project's memory on its **Memory** tab, next to its pages: the index (and how full it is), each
notebook as a reading page or its Markdown, and every change with who made it. They edit a notebook (a save made
after someone else's shows their text to merge), forget one with a reason, and restore it from **Forgotten** within
30 days, its line back in the index. Memory counts toward storage, and has its own line on the Usage page.

Claude Code keeps about 4,000 characters of a server's start text, so a long index is not sent there; the session
is told to read it with `memory_read` instead. The plugin's hook has no such limit. The `guide` tool's `memory`
topic has the full rules.

Scripts use the HTTP API, with the version in `ETag` and `If-Match`:

```bash
curl https://artifacts.example.com/api/projects/openartifactd/memory -H "Authorization: Bearer $OA_KEY"           # the notebooks
curl -i https://artifacts.example.com/api/projects/openartifactd/memory/MEMORY.md -H "Authorization: Bearer $OA_KEY" # text, ETag
curl -X PUT https://artifacts.example.com/api/projects/openartifactd/memory/deploy.md -H "Authorization: Bearer $OA_KEY" \
  -H 'If-Match: "<etag>"' -H "content-type: text/markdown" --data-binary @deploy.md                                # If-None-Match: * to create
```

### With an API key

For scripts, CI and clients without MCP sign-in, create a key at `<APP_URL>/settings/keys`,
one per agent. The key (`oa_…`) is shown once, so copy it then, and send it as the header
`Authorization: Bearer <key>`.

**Claude Code with a key:** run this once on each computer, with your key in place of
`oa_your_key`. Claude Code saves the key in `~/.claude.json`.

```bash
claude mcp add --transport http artifacts https://artifacts.example.com/mcp \
  --scope user --header "Authorization: Bearer oa_your_key"
```

To keep the key out of Claude Code's config, put it in an environment variable and add the
server with **single quotes**. Claude Code then reads `OA_KEY` each time it starts:

```bash
export OA_KEY=oa_your_key   # in ~/.zshrc or ~/.bashrc, so it is set wherever Claude Code starts
claude mcp add --transport http artifacts https://artifacts.example.com/mcp \
  --scope user --header 'Authorization: Bearer ${OA_KEY}'
```

With double quotes (`"… $OA_KEY"`) your shell fills in the value when you run the command:
the key ends up saved in `~/.claude.json` anyway, or saved empty if `OA_KEY` wasn't set yet,
and every call fails with 401. Check what was saved with `claude mcp get artifacts`, and
`claude mcp list` warns about a missing variable.

**On another machine:** the setup above stays on the computer where you ran it. On a server
or VM, run it there too. For Claude Code on the web, the claude.ai connector above is
simplest. To use a key there instead, set `OA_KEY` in the cloud environment's variables and
commit a `.mcp.json` like this to the repository (it holds no key):

```json
{
  "mcpServers": {
    "artifacts": {
      "type": "http",
      "url": "https://artifacts.example.com/mcp",
      "headers": { "Authorization": "Bearer ${OA_KEY}" }
    }
  }
}
```

The [plugin](plugins/openartifactd/) adds `publish`, `edit`, `doc` and `slides` skills that teach
the agent the upload-with-curl workflow. In Claude Code:

```bash
claude plugin marketplace add paulcedrick/openartifactd
claude plugin install openartifactd@openartifactd
```

**Other MCP clients** that support remote (Streamable HTTP) servers usually take an entry
like this; check where your client keeps it. Clients with MCP sign-in (Cursor, VS Code and
others) need only the `url` and open the browser to sign in; leave out `headers` for them:

```json
{
  "mcpServers": {
    "artifacts": {
      "url": "https://artifacts.example.com/mcp",
      "headers": { "Authorization": "Bearer <key>" }
    }
  }
}
```

**HTTP**, for scripts and CI. curl reads `$OA_KEY` on every run, so set it first
(`export OA_KEY=oa_your_key`, or a CI secret):

```bash
# one page
curl -X POST https://artifacts.example.com/api/artifacts \
  -H "Authorization: Bearer $OA_KEY" -H "content-type: application/json" \
  -d '{"title":"Q1 plan","project":"roadmap","tags":["plan"],"html":"<h1>…</h1>"}'

# several files: `file` keeps its name, `file:<path>` sets the path
curl -X POST https://artifacts.example.com/api/artifacts -H "Authorization: Bearer $OA_KEY" \
  -F title="Onboarding" -F file=@index.html -F file:assets/app.css=@app.css

# new version at the same link
curl -X POST https://artifacts.example.com/api/artifacts/<id>/versions \
  -H "Authorization: Bearer $OA_KEY" -F note="Shorter intro" -F file=@index.html
```

Docs have their own routes. Write Markdown; edits are ops on blocks, as `edit_doc` describes:

```bash
curl -X POST https://artifacts.example.com/api/docs -H "Authorization: Bearer $OA_KEY" \
  -H "content-type: application/json" -d '{"project":"roadmap","markdown":"# Q1 plan\n\nGoals…"}'
curl https://artifacts.example.com/api/docs/<id> -H "Authorization: Bearer $OA_KEY"   # blocks with ids and hashes
curl -X POST https://artifacts.example.com/api/docs/<id>/edits -H "Authorization: Bearer $OA_KEY" \
  -H "content-type: application/json" -d '{"note":"Owners","ops":[{"op":"insert","markdown":"## Owners"}]}'
curl https://artifacts.example.com/api/docs/<id>/comments -H "Authorization: Bearer $OA_KEY"   # open threads
curl -X POST https://artifacts.example.com/api/docs/<id>/comments -H "Authorization: Bearer $OA_KEY" \
  -H "content-type: application/json" -d '{"block":"<block id>","quote":"March","markdown":"Which week?"}'
curl -X POST https://artifacts.example.com/api/docs/<id>/restore -H "Authorization: Bearer $OA_KEY" \
  -H "content-type: application/json" -d '{"version":2}'
curl -OJ "https://artifacts.example.com/api/docs/<id>/export.md?v=2" -H "Authorization: Bearer $OA_KEY"
```

A Markdown file is published like a page: send `markdown` instead of `html` (it is stored as `index.md`), or
upload `.md` files with no HTML. Its first `#` heading, or a `title` in its front matter, names it.

```bash
curl -X POST https://artifacts.example.com/api/artifacts -H "Authorization: Bearer $OA_KEY" \
  -H "content-type: application/json" -d '{"project":"roadmap","markdown":"# Q1 plan\n\n- [ ] Goals"}'
curl https://artifacts.example.com/api/artifacts -H "Authorization: Bearer $OA_KEY" -F file=@README.md
```

Decks are pages with slides. `POST /api/decks {html, title?, theme?, project?, tags?}` makes one (or publish with
`kind=deck`), `GET /api/decks/<id>` returns its slides with ids and hashes, and edits are ops on slides, as
`edit_deck` describes:

```bash
curl -X POST https://artifacts.example.com/api/decks/<id>/edits -H "Authorization: Bearer $OA_KEY" \
  -H "content-type: application/json" \
  -d '{"note":"Owners","ops":[{"op":"insert","html":"<section data-layout=\"bullets\"><h2>Owners</h2></section>"}]}'
```

A deck's comments are on slides: `GET /api/decks/<id>/comments`, `POST /api/decks/<id>/comments {slide, markdown}`,
and replies and resolving as for docs below, under `/api/decks/<id>/comments/<thread>/`.

Replies go to `POST /api/docs/<id>/comments/<thread>/replies {markdown}` and
`POST /api/docs/<id>/comments/<thread>/resolve {resolved}` resolves or reopens a thread.

`GET /api/artifacts?q=&project=&agent=&tag=&sort=&kind=` lists and `GET /api/artifacts/<id>` reads. `q` finds words in
the title, summary, project or page text, in any order (`"a phrase"`, `-without`, `a or b` work too); results are
newest first, or best match first with `sort=relevance`. Repeat `tag` (`?tag=a&tag=b`) for artifacts with every one.
`GET /api/tags?project=` lists tags with how many artifacts have each, and
`PATCH /api/artifacts/<id> {tags, project, title}` changes them without a new version (`tags` replaces the list).
`DELETE /api/artifacts/<id>` deletes a page or doc with every version and file, and
`DELETE /api/artifacts/<id>/versions/<n>` deletes one old version. An agent can delete what it published; people
can delete what they published, and a workspace's owners and admins can delete anything in it.
Pages may contain HTML, CSS, JS, JSON, text, images and fonts: up to 200 files and
`MAX_UPLOAD_MB` (10 MB by default) per version.

## Self-hosting

On a server with Docker (amd64 or arm64), one command installs it, with nothing to clone:

```bash
curl -fsSL https://github.com/paulcedrick/openartifactd/releases/latest/download/install.sh | sh
```

It downloads the release's `compose.yml` and `Caddyfile`, asks for the app's domain, a host for
pages, how to get HTTPS and how people sign in (email and password needs no setup), writes `.env`
with a new `SESSION_SECRET` and database password, starts everything and waits until the app
answers. Run it again in the same folder to start it again; it keeps your
`.env`. Without a terminal, pass the answers as environment variables (listed at the top of
[install.sh](install.sh)).

You need two DNS records pointing at the server, such as `artifacts.example.com` for the app and
`pages.example.com` for uploaded pages. The bundled Caddy gets certificates for both, or use your
own proxy ([Coolify, Dokploy, Portainer](docs/platforms.md)). Teams that want every page on an
origin of its own can use a wildcard domain instead.
[docs/self-hosting.md](docs/self-hosting.md) covers DNS, TLS, the proxy, sign-in and storage, and
[docs/configuration.md](docs/configuration.md) lists every setting. To set it up by hand instead,
download `compose.yml`, `Caddyfile` and `env.example` from the [latest release](https://github.com/paulcedrick/openartifactd/releases/latest),
save the second as `.env`, fill it in, and run `docker compose up -d`.

Releases are tagged on GitHub with notes. `OA_VERSION` in `.env` picks `stable`, a minor line such as
`0.5` (patches only), an exact version, or `edge`; [upgrading](docs/self-hosting.md#versions-and-upgrading)
is `docker compose pull app && docker compose up -d app`.

## Development

Needs [Bun](https://bun.sh) and a Postgres database.

```bash
cp .env.example .env
# Set: APP_URL=http://localhost:8787  CONTENT_HOST={id}-art.localhost:8787
#      SESSION_SECRET=anything  DATABASE_URL=postgres://…  DEV_LOGIN=true
bun install
bun run dev
```

Open <http://localhost:8787> and use "Dev sign-in". `DEV_LOGIN=true` is refused for any
`APP_URL` other than `http://localhost`.

```bash
./check
```

typechecks and runs the tests in throwaway containers (Postgres and Bun), which is what CI
does. With Bun installed and `TEST_DATABASE_URL` pointing at an empty Postgres database, it
runs them directly.

A pull request that raises `version` in `package.json` releases that version when it merges;
see [releasing](docs/releasing.md).

A deployment can add rules and services without changing the app (limits per workspace, open
sign-up, email, its own routes and migrations) by starting it with an extension; see
[extensions](docs/extensions.md). Without one, nothing changes.

### The web UI

The screens are a [TanStack Start](https://tanstack.com/start) app in `src/web`, built from
[shadcn/ui](https://ui.shadcn.com) components (Base UI, Tailwind 4):

- `routes/` has one file per screen. Each route checks its search params (filters, sort, paging)
  and loads its data through a server function in `server/data.ts`.
- The first page comes from the server as HTML. After that, links, filters and paging change the
  screen in the browser without a page load, and hovering a link loads its data ahead of the click.
- The Hono app (`src/app.tsx`) stays in front of the UI. The content domain, sessions, the CSRF
  check, sign-in, the API and MCP are all handled there first. Only then does a request reach the
  UI, with the signed-in user and the app's services in its request context.

`bun run dev` runs Vite with hot reload, with the same Hono app in front (Vite can't hand doc
sockets to it, so in dev they go to a second Bun server on port 8789, `DEV_SOCKET_PORT`, through
Vite's proxy). `bun run build` writes
the UI to `dist/`, which `bun src/server.ts` serves in production. Add more shadcn components with
`bunx shadcn@latest add <name>`.

### The website

The website is plain HTML and CSS in [`site/`](site/). Changes to it go live on GitHub Pages when they
merge to `main` (`.github/workflows/pages.yml`); open `site/index.html` in a browser to preview.

## Roadmap

- Comments on artifacts, and design option groups where people pick one
- Shareable links for people without an account

## License

[Elastic License 2.0](LICENSE). Copyright 2026 Paul Cedrick.

You may use, copy, change and redistribute openartifactd, including running it for your company,
as long as you keep the copyright and license notices. You may not offer it to others as a hosted
or managed service. Changed copies must say that they were changed.
