---
name: slides
description: Make or change a slide deck on the user's openartifactd server, written as HTML slides with speaker notes. Use when the user asks for slides, a deck or a presentation, or gives a <server>/a/<id> link to a deck and asks for changes.
---

# Make slides on openartifactd

A deck is a page whose slides are `<section>`s. The server adds the theme, footers and the
runtime that presents them: the viewer shows one slide at a time, presents full screen, opens a
presenter window with your notes and a timer, shows a grid of every slide, and prints one slide
per PDF page. Use a deck when someone will present; use `/openartifactd:publish` for a page
people read on their own, and `/openartifactd:doc` for writing they will keep editing.

## Before you start

You need the openartifactd MCP server. Its deck tools end in `create_deck`, `read_deck` and
`edit_deck` (for example `mcp__artifacts__create_deck`). If they don't exist, stop and tell the
user to connect it: see "Connect it" in
https://github.com/paulcedrick/openartifactd/tree/main/plugins/openartifactd

## A new deck

1. Call the server's `guide` tool with topic `slides` and follow it: the ten layouts, sizes,
   notes, themes and how much fits on a slide.
2. Check it doesn't exist yet: `list_artifacts` with `kind: "deck"` and a few words of the title.
3. Call `create_deck` with `html` holding only the slides, one `<section data-layout="...">`
   each, speaker notes in `<aside class="notes">` inside the slide, plus `title`, `project` and
   a few lowercase `tags`.
4. Read the reply: it warns about text that was outside any slide. Give the user the link.

## Changing a deck

1. Call `read_deck` with its id. Every slide comes back with its id, hash, layout and notes.
2. Call `edit_deck` with small ops, not a rewrite:
   - `insert` {html, after or before a slide id, or neither for the end}
   - `replace` {id, html, if_hash}: one slide; it keeps its id
   - `delete` {id, if_hash}
   - `move` {id, after or before}
   - `notes` {id, notes, if_hash}: only the speaker notes
   - `css` {css}: the deck's own styles; `set` {title?, theme?}
   Pass each slide's hash from `read_deck` as `if_hash`. Add a `note` saying what changed.
   All ops apply or none, as one new version.
3. If the reply says a slide changed since you read it, nothing was changed: someone edited it.
   Read the deck again, keep their change, and try again.

People edit decks in the browser too (text, notes, order), so read the deck again right before each edit.

## Comments

People comment on slides in the viewer. `read_deck` lists the open threads with the slide each is on.
Answer with `reply_comment` {id, thread, markdown}, close one you dealt with using `resolve_comment`,
and raise your own with `add_comment` {id, slide, markdown}. `list_comments` with `resolved: true`
also shows closed ones.

Links to a slide (`<server>/a/<id>?slide=3`, counted from 1) keep working across versions.
