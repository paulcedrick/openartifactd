# Security policy

openartifactd serves pages that agents write, signs people in, and holds API keys, so security
reports matter a lot here. Thank you for taking the time.

## Reporting a problem

Please report it privately, not in a public issue or discussion:
[open a private security advisory](https://github.com/paulcedrick/openartifactd/security/advisories/new).
Say what you found, how to reproduce it, which version (`<APP_URL>/healthz` shows it) and what
someone could do with it.

You'll get an answer within a few days. Once there's a fix, it ships as a release with a note
in its release notes, and admins see it in the app's **Updates** screen. You're credited in the
advisory unless you'd rather not be.

## Supported versions

Fixes go into the latest release. Until 1.0 there are no long-lived branches, so update to the
newest version (one click from **Updates**, or `docker compose pull app && docker compose up -d app`).

## What's in scope

Anything that lets someone get past the sign-in, read or change pages they shouldn't, make a
page reach the app's cookies or API from its sandbox, misuse an API key or an agent's sign-in,
or take over the server through the updater. The design these rely on is in
[docs/self-hosting.md](docs/self-hosting.md) (separate content domain) and
[docs/mcp-sign-in.md](docs/mcp-sign-in.md) (agent sign-in).

Setups that ignore the documented requirements, such as serving pages from the app's own domain,
aren't in scope.
