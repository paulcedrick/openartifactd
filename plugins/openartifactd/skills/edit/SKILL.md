---
name: edit
description: Read or change a page already published on the user's openartifactd server, and publish the change as a new version at the same link. Use when the user shares an artifact link (<server>/a/<id>), or asks to read, review, fix or update a published artifact.
---

# Read or edit a published artifact

Uses the openartifactd MCP tools (names ending in `read_artifact`, `start_upload`,
`list_artifacts`). If they're missing, tell the user to connect the server: see "Connect it"
in https://github.com/paulcedrick/openartifactd/tree/main/plugins/openartifactd

## Find the artifact

The id is the last part of the link: `<server>/a/<id>`. Without a link, call
`list_artifacts` with words from the title and confirm with the user if several match.

## Just read it

Call `read_artifact` with the `id`. It returns the version history line, the file list, and
the text files inline. Use `version` for an older version and `path` for one file. For a large
page the reply says it's too large to show; read single files with `path` instead.

## Change it

1. Call `read_artifact` with `id` and `inline: false`. Run the download script from the reply:
   it creates an `artifact-<id>/` folder in the current directory with every file. Its links
   work for 2 hours. Use a scratch location, not the user's repo, unless they asked for the
   files there.
2. Edit the files in `artifact-<id>/` with your normal editing tools. Keep paths the same
   unless the change needs new files.
3. Call `start_upload` with the same `id` and a `note` saying what changed.
4. From inside `artifact-<id>/`, upload every file (the new version replaces the whole file
   set):

   ```bash
   args=()
   while IFS= read -r f; do args+=(-F "file:${f#./}=@${f}"); done < <(find . -type f ! -name '.*' | sort)
   curl -sS --fail-with-body "UPLOAD_URL" "${args[@]}"
   ```

5. Tell the user the new version number and the link. The link stays the same; the viewer
   shows the latest version and keeps older ones in its history.
