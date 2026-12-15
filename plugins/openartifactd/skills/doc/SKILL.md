---
name: doc
description: Write or edit a doc on the user's openartifactd server, a live document people also edit in the browser. Use when the user asks for a doc, plan, spec, notes or report to keep working on with others, or gives a <server>/a/<id> link to a doc and asks for changes.
---

# Write a doc on openartifactd

A doc is an artifact people edit in the browser like Notion: blocks, drag and drop, live cursors.
You write and change it in Markdown, and your edits merge with what people are
typing at the same moment. Use a doc for writing people will keep working on; use
`/openartifactd:publish` for designed or interactive HTML pages.

## Before you start

You need the openartifactd MCP server. Its doc tools end in `create_doc`, `read_doc` and
`edit_doc` (for example `mcp__artifacts__create_doc`). If they don't exist, stop and tell the
user to connect it: see "Connect it" in
https://github.com/paulcedrick/openartifactd/tree/main/plugins/openartifactd

## A new doc

1. Check it doesn't exist yet: `list_artifacts` with `kind: "doc"` and a few words of the title.
2. Call `create_doc` with `markdown` that starts with a `# Title` line (that heading is the
   doc's title), plus `project` (the repo or product) and a few lowercase `tags`.
3. Give the user the link from the reply.

## Changing a doc

1. Call `read_doc` with its id. Every block comes back as `[id · hash · type] markdown`.
2. Call `edit_doc` with small ops, not a rewrite: people may be typing in it right now.
   - `insert` {markdown, after or before a block id, or neither for the end}
   - `replace` {id, markdown, if_hash}: one block; one block for one keeps its id
   - `delete` {id, if_hash}
   - `find` {text, with, in?}: change words in place, keeping formatting and what's typed around them
   - `move` {id, after or before}
   Pass each block's hash from `read_doc` as `if_hash`. Add a `note` saying what changed.
3. If the reply says a block changed since you read it, nothing was changed: someone edited
   it. Look at the block as it is now (the reply shows it), keep their words, and try again.

## Comments

People comment on words in a doc, and `read_doc` lists the open threads at the end, each with
its id, the block and words it is on, and the comments.

- When asked to work through the comments, make the change with `edit_doc`, then answer with
  `reply_comment` {id, thread, markdown} saying what you did, and `resolve_comment` {id, thread}
  when it is dealt with. Leave a thread open if the person still has to decide something.
- To ask a question or flag something on specific words, use `add_comment` {id, block, quote,
  markdown} instead of writing it into the doc. `quote` must be words in that block exactly as
  written; leave it out to comment on the whole block.
- `list_comments` {id, resolved: true} shows resolved threads too.

## Versions

Each `edit_doc` call saves a version with your note, so one call per meaningful change is
better than many tiny ones. Docs hold text, lists, check lists, tables, quotes, code and links;
images are added by people in the browser. People can open an old version, see what changed
since the one before, and restore it; restoring makes a new version, so nothing is lost.
