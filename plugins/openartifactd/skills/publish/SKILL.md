---
name: publish
description: Publish an HTML page (a plan, report, review, prototype or design option) to the user's openartifactd server and share the link. Use when the user asks to publish, share or post a page as an artifact, or to "make an artifact" they can send to someone.
---

# Publish a page to openartifactd

openartifactd is a self-hosted page library: people who can sign in to the server can open
what you publish; nobody else can. Pages are static HTML, CSS, JS, JSON, images and fonts, up
to the server's size limit (10 MB and 200 files per version by default).

## Before you start

You need the openartifactd MCP server. Its tools end in `start_upload`, `read_artifact`,
`list_artifacts`, `get_artifact` and `publish_artifact` (for example
`mcp__artifacts__start_upload`). If none of these tools exist, stop and tell the user to
connect it: see "Connect it" in
https://github.com/paulcedrick/openartifactd/tree/main/plugins/openartifactd

## Steps

0. **Read the guide.** Call the server's `guide` tool once per session before your first page
   (for example `mcp__artifacts__guide`) and follow it: which visual fits the content, layout,
   colours (including the server's house style), and checking the page before publishing.
1. **Write the page to a folder on disk.** Put the entry page at `index.html`. Use relative
   links for CSS, JS and images. A single self-contained `index.html` is simplest. Don't put
   secrets in it: everyone who can sign in to the server can read it.
2. **Update instead of duplicating.** If the user means a page that's already published (they
   gave a `<server>/a/<id>` link, or it was published earlier in this session), use that id.
   If unsure, call `list_artifacts` with a few words from the title.
3. **Get an upload link.** Call `start_upload` with:
   - `title`: short, as it should appear in the index (a new artifact only)
   - `project`: the repo or product it belongs to
   - `tags`: a few lowercase words, e.g. `plan`, `design`, `report`
   - `id` and `note` when publishing a new version: the note says what changed
4. **Upload with curl from the page's folder.** The tool's reply has the command for a single
   `index.html`. For several files, send every file with its path inside the artifact:

   ```bash
   cd path/to/page
   args=()
   while IFS= read -r f; do args+=(-F "file:${f#./}=@${f}"); done < <(find . -type f ! -name '.*' | sort)
   curl -sS --fail-with-body "UPLOAD_URL" "${args[@]}"
   ```

   The link works once, for 10 minutes. If the upload is refused (file type, size), fix the
   files and run the same command again. If the link expired or was used, call `start_upload`
   again.
5. **Share the link.** The reply is JSON with `id`, `version` and `url`. Give the user the
   `url`, and say whether it's a new artifact or a new version.

## If curl can't reach the server

Some sandboxes block outbound hosts. If curl fails with a network or proxy error (not an HTTP
error from the server), publish with `publish_artifact` instead, passing the files as
`files: [{path, content}]` (base64 with `encoding: "base64"` for images). It costs more tokens
because the page goes through the tool call, so use it only as a fallback.
