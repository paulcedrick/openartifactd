---
name: memory
description: Keep this project's memory on openartifactd up to date, the way Claude Code projects do. Use at the start of work in a repository, when you learn something a later session should know (a decision, a setup detail, a gotcha), when a saved note turns out wrong or stale, or when the user asks to remember or forget something.
---

# Project memory

Uses the openartifactd MCP tools whose names start with `memory_`. If they're missing, tell the
user to connect the server: see https://github.com/paulcedrick/openartifactd/tree/main/plugins/openartifactd

The project is the git repository's name unless the session start said otherwise. Pass it as
`project` to every memory tool.

## At the start

The start hook usually puts `MEMORY.md` in front of you. If not, call `memory_read` with
`name: "MEMORY.md"`. Then open only the notebooks whose description fits the task.

## Saving

- Save what a later session would otherwise have to ask again: decisions, how things are set up, gotchas.
- Save it when you learn it, not at the end.
- One notebook per subject. Look in `memory_list` for one that fits and add to it with
  `memory_append`, or correct it with `memory_edit`, before starting another.
- A new notebook: `memory_write` with `if_version: "new"`, starting with front matter:

  ```markdown
  ---
  name: Cloud deployment
  description: Read before touching the live cloud app, its DNS or its deploy settings
  ---
  - Runs on coolify.example.com; compose file in deploy/.
  ```

  Then add one line for it to `MEMORY.md` in the same step:
  `- [Cloud deployment](cloud-deploy.md): Coolify, DNS, deploys`.
- Every change needs `if_version`, the version `memory_read` gave you. If it's refused because
  someone changed it since, the reply has the current text: merge your change into it and save again.

## Not saving

- Nothing the repository already records: code, its history, its docs.
- Nothing that only matters to this one task.
- No keys, passwords or other secrets: the whole workspace can read memory. Name where a secret
  lives (an environment variable) instead.

## Forgetting

Memory is notes from earlier sessions, not facts: check anything that may have changed. When a
notebook is partly wrong, fix it with `memory_edit`. When it no longer applies at all, call
`memory_forget` with a reason. Agents stop seeing it at once, its line leaves `MEMORY.md`, and
people can restore it for 30 days.
