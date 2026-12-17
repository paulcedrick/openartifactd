#!/usr/bin/env bash
# Claude Code start hook: tells the session which openartifactd project it works in, so it starts with that
# project's memory (MEMORY.md and the rules for keeping it).
#
# The project is the git repository's name (from its origin remote, else its folder), or OA_PROJECT when set.
# With OA_URL (your server, like https://artifacts.example.com) and OA_KEY (an API key) set, the hook fetches the
# index itself and it lands in the session's first context. Without them, it asks the session to read the index with
# the memory_read tool, through the MCP server you connected (sign-in works there, no key needed).
# Outside a git repository and with no OA_PROJECT, it says nothing.

set -u

project="${OA_PROJECT:-}"
if [ -z "$project" ]; then
  remote="$(git config --get remote.origin.url 2>/dev/null || true)"
  if [ -n "$remote" ]; then
    remote="${remote%/}"
    remote="${remote%.git}"
    project="${remote##*/}"
    project="${project##*:}"
  else
    top="$(git rev-parse --show-toplevel 2>/dev/null || true)"
    [ -n "$top" ] && project="$(basename "$top")"
  fi
fi
[ -z "$project" ] && exit 0

# The project's name in a URL path.
encode() {
  local s="$1" out="" c i
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [a-zA-Z0-9.~_-]) out+="$c" ;;
      *) out+="$(printf '%%%02X' "'$c")" ;;
    esac
  done
  printf '%s' "$out"
}

if [ -n "${OA_URL:-}" ] && [ -n "${OA_KEY:-}" ]; then
  if text="$(curl -fsS --max-time 6 -H "Authorization: Bearer ${OA_KEY}" "${OA_URL%/}/api/projects/$(encode "$project")/memory/start" 2>/dev/null)"; then
    printf '%s\n' "$text"
    exit 0
  fi
fi

cat <<TEXT
# Project memory: $project

This session works in the project "$project" (the git repository's name). It may keep project memory on openartifactd.
Before you start the task, call the openartifactd MCP tool memory_read with project "$project" and name "MEMORY.md",
and follow the rules that come with it. If the project has no memory yet, start it when you learn something a later
session should know (guide topic "memory" has the rules). If the memory tools aren't connected, carry on without them.
TEXT
