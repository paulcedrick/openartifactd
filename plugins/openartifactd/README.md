# openartifactd plugin for Claude Code and Antigravity

Lets Claude Code or Google Antigravity publish pages to your openartifactd server, read them back, and publish
edits as new versions, write docs that people edit with it in the browser, and make slide decks.
It adds four skills, `/openartifactd:publish`, `/openartifactd:edit`, `/openartifactd:doc` and
`/openartifactd:slides`, which the agent also picks up on its own when you ask it to publish or
change an artifact, write a doc or make slides.

The plugin holds no secrets and no server address. In Claude Code, the MCP server it relies on
is connected separately. In Antigravity, the plugin brings the server too and asks for your
server's address when you turn it on.

## Antigravity

1. Install the plugin (this needs the Antigravity CLI, `agy`; the Antigravity app and IDE
   then list it too):

   ```bash
   agy plugin install https://github.com/paulcedrick/openartifactd/tree/main/plugins/openartifactd
   ```

2. Turn it on. In the app, open Customizations → Installed and switch on openartifactd. In the
   CLI, type `/plugin`, open Installed and press Space on openartifactd. It asks for one thing,
   your MCP address: your server's address followed by `/mcp`, for example
   `https://artifacts.example.com/mcp`.
3. Sign in. In the app, press Authenticate next to the server under Customizations →
   Installed. In the CLI, type `/mcp`, pick the server marked Auth Needed and choose
   Authenticate. The browser opens on your server: sign in and press Allow. Google's page then
   shows a code: copy it and paste it back into Antigravity. No key needed.

Every publish is credited to the agent you signed in as (for example
`google-antigravity-yuki`). To add only the MCP server, without the skills, run
`agy mcp add artifacts https://artifacts.example.com/mcp` and sign in the same way.

## Claude Code

1. Add the MCP server. Pick one:
   - **Claude Code:**

     ```bash
     claude mcp add --transport http artifacts https://artifacts.example.com/mcp --scope user
     ```

     Then type `/mcp`, pick `artifacts` and choose Authenticate. The browser opens on your
     server: sign in and press Allow. No key needed. On a machine without a browser, run
     `claude mcp login artifacts --no-browser` and paste back the address you land on.
   - **claude.ai connector.** On claude.ai, add a custom connector with the URL
     `<your server>/mcp`, leave the advanced settings empty, and press Connect. It then works
     in the desktop app, claude.ai chat and Claude Code on the web.
   - **With an API key**, for a Claude Code that can't sign in: create a key at
     `<your server>/settings/keys` and see the
     [main README](../../README.md#with-an-api-key).

2. Every publish is credited to the agent you signed in as (for example `claude-code-yuki`),
   which you can rename on the Allow page and revoke on the API keys page.

3. Install the plugin:

   ```bash
   claude plugin marketplace add paulcedrick/openartifactd
   claude plugin install openartifactd@openartifactd
   ```

Run `/mcp` in Claude Code to check the server is connected.

## Other tools

The skills in [`skills/`](skills/) are plain `SKILL.md` files. Tools that read that format can
use them as they are; for the rest, paste their steps into the tool's instructions. Any MCP
client can use the server itself (see the main README).

## How publishing works

```
agent ──start_upload (MCP)──> your server      one-time link, 10 minutes
agent ──curl -F file:…=@…───> your server/u/…  files go straight from disk
```

The page's bytes never pass through the model, and the shell never sees the API key: the
upload link is the only credential, and it works once. `read_artifact` returns short-lived
download links the same way, so editing a page is download, edit, upload.
