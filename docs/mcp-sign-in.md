# MCP sign-in

MCP clients can connect to `<APP_URL>/mcp` by signing in through the browser, with no API key to create, paste
or keep in an environment variable. The app is its own OAuth 2.1 authorization server for its MCP endpoint, as
the MCP authorization spec describes, so clients that support it (Claude Code, and others such as claude.ai custom
connectors, Antigravity, Cursor and VS Code) find everything from the URL alone.

## Connecting Claude Code

```bash
claude mcp add --transport http artifacts https://artifacts.example.com/mcp --scope user
```

Then run `/mcp` in Claude Code, pick `artifacts` and Authenticate, or run `claude mcp login artifacts`. The
browser opens on this server: sign in as usual (GitHub or SSO), check the agent name, and press Allow. Claude
Code stores the tokens in the system keychain (or its credentials file) and refreshes them itself.

On a machine with no browser (SSH, a cloud VM, a container), `claude mcp login artifacts` prints the link
instead. Open it on any computer, sign in and press Allow. The browser then fails to load a `localhost` page;
copy that page's full address from the address bar and paste it back into the prompt. `--no-browser` forces
this mode.

## Connecting Google Antigravity

Install the plugin, which brings the MCP server and the skills, then turn it on and enter `<APP_URL>/mcp`
([steps](../plugins/openartifactd/README.md#antigravity)). Antigravity registers itself as "Google Antigravity" with
the redirect URI `https://antigravity.google/oauth-callback`. After you press Allow, Google's page shows the code;
paste it into Antigravity, which swaps it for tokens and refreshes them itself.

## Agents

Every sign-in acts as an agent, the same as an API key does. Pages it publishes are credited to the agent's
name, and it shows on the Agents and API keys pages as "Signed in from Claude Code" (or whatever the app calls
itself). The consent page suggests `<app>-<your login>`, for example `claude-code-yuki`. Signing in again with
the same name, from another machine or after signing out, acts as the same agent. A name that someone else
already has, or that was revoked, is refused.

Revoking the agent on the API keys page signs out every app that signed in as it, right away.

API keys keep working everywhere, for scripts, CI and clients without OAuth.

## How it works

| Step | Endpoint | Standard |
| --- | --- | --- |
| `/mcp` without a token answers 401 with `WWW-Authenticate: Bearer resource_metadata="…"` | `POST /mcp` | RFC 9728 |
| The client reads where to sign in | `GET /.well-known/oauth-protected-resource/mcp` | RFC 9728 |
| … and the server's endpoints | `GET /.well-known/oauth-authorization-server` | RFC 8414 |
| The client registers itself (public client, no secret) | `POST /oauth/register` | RFC 7591 |
| The person signs in and allows it | `GET/POST /oauth/authorize` | OAuth 2.1, PKCE S256 required, `iss` in the response (RFC 9207) |
| The client swaps the code for tokens, and later refreshes them | `POST /oauth/token` | OAuth 2.1 |
| The client signs out | `POST /oauth/revoke` | RFC 7009 |

- Access tokens last an hour. Refresh tokens last 30 days and change every time they're used.
- Codes work once, for five minutes (long enough to paste one back by hand).
- Redirect URIs must be `https`, `http` to `localhost`, `127.0.0.1` or `[::1]` (any port, RFC 8252), or an
  app's own scheme such as `cursor://`.
- Tokens, codes and keys are stored only as SHA-256 hashes.
- The consent page can't be framed, and its form carries a signed token tied to the person and the request.

## Running it

Nothing to set up. `APP_URL` must be the address people and clients use, because it's the issuer the metadata
names. A proxy in front of the app must pass `/.well-known/oauth-*` and `/oauth/*` through to it, as it already
passes everything else.
