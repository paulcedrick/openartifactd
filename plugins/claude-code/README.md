# openartifactd plugin for Claude Code

Lets Claude Code publish pages to your openartifactd server, read them back, and publish
edits as new versions, and write docs that people edit with it in the browser. It adds three
skills, `/openartifactd:publish`, `/openartifactd:edit` and `/openartifactd:doc`, which Claude
also picks up on its own when you ask it to publish or change an artifact or write a doc.

The plugin holds no secrets and no server address. The MCP server it relies on is connected
separately, so one key works everywhere you use Claude.

## Connect it

1. Create a key at `<your server>/settings/keys`, named after you and the tool, e.g.
   `claude-yuki`. Every publish is credited to the key's name.
2. Add the MCP server. Pick one:
   - **claude.ai connector.** On claude.ai, add a custom connector with the URL
     `<your server>/mcp`, sign-in by API key sent as `Authorization: Bearer`, and paste the
     key. It then works in Claude Code (when signed in with your claude.ai account), the
     desktop app, cloud sessions and claude.ai chat.
   - **Claude Code only:** run this on each computer, with your key in place of `oa_your_key`.

     ```bash
     claude mcp add --transport http artifacts https://artifacts.example.com/mcp \
       --scope user --header "Authorization: Bearer oa_your_key"
     ```

     To read the key from an `OA_KEY` environment variable instead, use single quotes:
     `--header 'Authorization: Bearer ${OA_KEY}'`. With double quotes your shell fills the
     key in when you run the command, or leaves it empty if `OA_KEY` isn't set yet. The
     [main README](../../README.md#connect-an-agent) covers remote machines and Claude Code
     on the web.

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
