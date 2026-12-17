// Project memory: what agents learn about a project, kept for the next session, the way Claude Code projects do it.
//
//   project "openartifactd"
//   ├── MEMORY.md               the index: one link line per notebook, a few short facts. 8 KB at most.
//   ├── tasqmate-tracking.md    a notebook: front matter (name, description), then notes on one subject.
//   └── cloud-deploy.md         warned over 4 KB, refused over 32 KB.
//
// Agents read the index at the start of a session (the MCP server sends it, or the Claude Code plugin's start hook
// asks for it), open the notebooks the task touches, and save as they learn. Every change names the version it read,
// so two agents never overwrite each other: a stale change is refused with the text as it is now.
//
// Forgetting hides a notebook from agents at once and takes its line out of the index. People can restore it for
// FORGET_DAYS days; after that it is deleted. The text lives in the database (migration 0018), not file storage.

import type { TransactionSQL } from "bun";
import type { Actor } from "./artifacts.ts";
import type { Db } from "./db.ts";
import { randomString } from "./crypto.ts";
import { Seam } from "./extension.ts";
import { frontMatter } from "./markdown.ts";
import type { WorkspaceId } from "./workspaces.ts";

export const INDEX = "MEMORY.md";
/** The index is sent at the start of every session, so it stays small. */
export const INDEX_LIMIT = 8 * 1024;
/** Past this a notebook still saves, with a reminder to split it by subject. */
export const NOTEBOOK_WARN = 4 * 1024;
export const NOTEBOOK_LIMIT = 32 * 1024;
/** How long people can restore a forgotten notebook. */
export const FORGET_DAYS = 30;

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const NAME_MAX = 80;
const PROJECT_MAX = 200;
const REASON_MAX = 500;

/** The rules every agent gets with the index: what to save, what not to, and when to forget. */
export const MEMORY_RULES = `How to use project memory:
- Read the index first (it is below, or memory_read MEMORY.md). Open only the notebooks the task touches.
- Save what a later session would otherwise have to ask again: decisions, how things are set up, gotchas.
- One notebook per subject. Update the one that exists (memory_edit, memory_append) before starting another.
- A new notebook gets one line in MEMORY.md in the same step: - [Name](name.md): when to read it.
- Save it when you learn it, not at the end of the task.
- Memory is notes from earlier sessions, not facts: check anything that may have changed.
- Don't save what the repository already records (code, its history, its docs), or what only matters to this task.
- Never save keys, passwords or other secrets: the whole workspace can read memory.
- When a notebook turns out wrong, correct it. When it no longer applies, memory_forget it with a reason.
- The index only points: don't copy a notebook into it.
- Every change needs if_version: the version memory_read gave you (or "new" for a new notebook).`;

/** The memory topic of the guide tool: the rules above, with the formats and limits spelled out. */
export const MEMORY_GUIDE = `## Project memory

Each project keeps a memory: a MEMORY.md index and small Markdown notebooks. Agents read the index when a session
starts, open the notebooks a task touches, and save what they learn so the next session doesn't have to ask again.
People see it on the project's page, where they can correct or forget it.

${MEMORY_RULES}

### Notebooks

Lowercase words joined by dashes, ending in .md (cloud-deploy.md), one flat folder per project. Each starts with
front matter naming it and saying when to read it:

\`\`\`markdown
---
name: Cloud deployment
description: Read before touching the live cloud app, its DNS or its deploy settings
---
- Runs on coolify.example.com, compose file in deploy/.
- Dec 16: DNS moved to Cloudflare; the old records are gone.
\`\`\`

The description says when to read it, not only what's in it: agents choose what to open from the list.
Over ${NOTEBOOK_WARN / 1024} KB a notebook saves with a reminder to split it; over ${NOTEBOOK_LIMIT / 1024} KB it is refused.

### The index

MEMORY.md has no front matter: a title, then one line per notebook and a few short facts. It is capped at
${INDEX_LIMIT / 1024} KB, because every session starts with it.

\`\`\`markdown
# openartifactd memory
- [Cloud deployment](cloud-deploy.md): Coolify, DNS, waitlist
- Release rule: tag a release when a feature merges.
\`\`\`

### The tools

- memory_list: each notebook's name, description, size, and who changed it last. Without a project: the projects that have memory.
- memory_read: a notebook's text and its version.
- memory_write: create a notebook (if_version "new") or replace one whole.
- memory_edit: replace text that appears exactly once.
- memory_append: add lines at the end; the usual way to add a fact.
- memory_forget: hide a notebook that is wrong or no longer applies, with a reason. Its index line goes too.
  People can restore it for ${FORGET_DAYS} days.

Every tool takes project; it defaults to the one in the connection link (…/mcp?project=name). A change made with an
old version is refused with the text as it is now, and who changed it: merge your change into that and save again.`;

/** A refused memory change, with what to do instead. `current` is the text as it stands, for a stale change. */
export class MemoryError extends Error {
  override name = "MemoryError";
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 413 = 400,
    readonly current?: { text: string; version: string; by: string | null; updated_at: Date },
  ) {
    super(message);
  }
}
/** By name, like PublishError: the screens' build has its own copy of the class. */
export const isMemoryError = (e: unknown): e is MemoryError => e instanceof Error && e.name === "MemoryError";

/** A notebook as listed: everything but its text. */
export type NotebookInfo = {
  name: string;
  title: string | null;
  description: string | null;
  size: number;
  version: string;
  updated_at: Date;
  by: string | null;
};
export type Notebook = NotebookInfo & { project: string; text: string };
export type ForgottenNotebook = { id: number; name: string; title: string | null; description: string | null; size: number; forgotten_at: Date; reason: string | null; by: string | null; restorable_until: Date };
export type MemoryProject = { project: string; notebooks: number; updated_at: Date };
export type MemoryChange = { kind: string; reason: string | null; by: string | null; created_at: Date; size: number | null };
export type Saved = { project: string; name: string; version: string; size: number; created: boolean; notices: string[] };

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
const newVersion = () => randomString(8, "abcdefghijklmnopqrstuvwxyz0123456789");
const ago = (d: Date) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129_600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
};

/** MEMORY.md under any spelling, or a notebook name as it must be written. */
export function memoryName(raw: unknown): string {
  const name = String(raw ?? "").trim().replace(/^\.?\/+/, "");
  if (name.toLowerCase() === INDEX.toLowerCase()) return INDEX;
  if (!name) throw new MemoryError(`Name the notebook, like cloud-deploy.md, or ${INDEX} for the index.`);
  if (name.length > NAME_MAX || !NAME_RE.test(name)) {
    const hint = name
      .toLowerCase()
      .replace(/\.(md|markdown)$/, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, NAME_MAX - 3);
    throw new MemoryError(`Notebook names are lowercase words joined by dashes, ending in .md, in one flat folder${hint ? `: try ${hint}.md` : ""}.`);
  }
  return name;
}

/** A project's name as given: trimmed, not empty, not too long. */
export function projectName(raw: unknown): string {
  const p = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!p) throw new MemoryError("Say which project: pass project, usually the repository's name.");
  if (p.length > PROJECT_MAX) throw new MemoryError(`Keep the project name to ${PROJECT_MAX} characters.`);
  return p;
}

/** Projects match ignoring case, spaces and dashes, so the repository openartifactd finds the project "Open Artifactd". */
const loose = (p: string) => p.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// Patterns of credentials that should never be kept where a whole workspace reads them.
const SECRETS: [RegExp, string][] = [
  [/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/, "a private key"],
  [/\b(?:oa|oat|oar)_[A-Za-z0-9]{30,}/, "an openartifactd key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, "a GitHub token"],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/, "a GitHub token"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/, "an API key"],
  [/\b[rs]k_live_[A-Za-z0-9]{16,}/, "a Stripe key"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "a Google API key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "a token"],
  [/(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["']?(?![$<{])[A-Za-z0-9/+_.\-]{16,}/i, "a password or key"],
];

/** What secret the text seems to hold, or null. */
export function looksSecret(text: string): string | null {
  for (const [re, what] of SECRETS) if (re.test(text)) return what;
  return null;
}

/** The name and description a notebook's front matter gives, or a refusal that shows the template. */
function readFrontMatter(name: string, text: string): { title: string; description: string } {
  const fm = frontMatter(text);
  const get = (k: string) => fm.data.find(([key]) => key.toLowerCase() === k)?.[1]?.trim() || undefined;
  const title = get("name");
  const description = get("description");
  if (!title || !description) {
    const missing = [!title && "name", !description && "description"].filter(Boolean).join(" and ");
    throw new MemoryError(
      `${name} needs front matter with a name and a description (it has no ${missing}). Start it like this:\n\n---\nname: Cloud deployment\ndescription: Read before touching the live cloud app, its DNS or its deploy settings\n---\n`,
    );
  }
  return { title: title.slice(0, 200), description: description.slice(0, 500) };
}

/** The index's lines that link to a notebook, as [text](name.md) or [text](./name.md). */
function linesFor(index: string, name: string): string[] {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\]\\((?:\\./)?${esc}\\)`);
  return index.split("\n").filter((l) => re.test(l));
}

type Row = {
  id: string | number;
  project: string;
  name: string;
  title: string | null;
  description: string | null;
  text: string;
  version: string;
  updated_at: Date;
  by: string | null;
  index_line?: string | null;
};

export class Memory {
  constructor(
    private db: Db,
    readonly seam: Seam = new Seam(),
  ) {}

  // ----- reading -----

  /** The projects that have memory, most recently changed first. */
  async projects(ws: WorkspaceId): Promise<MemoryProject[]> {
    await this.purge(ws);
    const rows = await this.db.in(ws)`
      select (array_agg(project order by updated_at desc))[1] as project, count(*)::int as notebooks, max(updated_at) as updated_at
      from memory_notebooks where workspace_id = ${ws} and forgotten_at is null
      group by lower(project) order by max(updated_at) desc`;
    return rows.map((r: MemoryProject) => ({ project: r.project, notebooks: r.notebooks, updated_at: r.updated_at }));
  }

  /**
   * The project's name as this workspace spells it: from its memory, else its pages, matched ignoring case, spaces
   * and dashes. A project no one has used yet keeps the name as given.
   */
  async resolve(ws: WorkspaceId, raw: unknown): Promise<string> {
    const p = projectName(raw);
    const rows: { project: string; memory: boolean }[] = await this.db.in(ws)`
      select project, true as memory from (select distinct project from memory_notebooks where workspace_id = ${ws}) m
      union all
      select project, false from (select distinct project from artifacts where workspace_id = ${ws} and project is not null) a`;
    const exact = rows.find((r) => r.memory && r.project.toLowerCase() === p.toLowerCase()) ?? rows.find((r) => r.project.toLowerCase() === p.toLowerCase());
    if (exact) return exact.project;
    const near = rows.find((r) => r.memory && loose(r.project) === loose(p)) ?? rows.find((r) => loose(r.project) === loose(p));
    return near?.project ?? p;
  }

  /** The project's live notebooks, the index first, then by name. */
  async list(ws: WorkspaceId, project: string): Promise<NotebookInfo[]> {
    await this.purge(ws);
    const rows = await this.db.in(ws)`
      select n.name, n.title, n.description, octet_length(n.text)::int as size, n.version, n.updated_at, coalesce(k.label, u.login) as by
      from memory_notebooks n left join api_keys k on k.id = n.updated_by_key left join users u on u.id = n.updated_by_user
      where n.workspace_id = ${ws} and lower(n.project) = lower(${project}) and n.forgotten_at is null
      order by n.name <> ${INDEX}, n.name`;
    return rows as NotebookInfo[];
  }

  /** One live notebook with its text, or null. */
  async get(ws: WorkspaceId, project: string, name: string): Promise<Notebook | null> {
    const [r] = await this.db.in(ws)`
      select n.project, n.name, n.title, n.description, n.text, octet_length(n.text)::int as size, n.version, n.updated_at, coalesce(k.label, u.login) as by
      from memory_notebooks n left join api_keys k on k.id = n.updated_by_key left join users u on u.id = n.updated_by_user
      where n.workspace_id = ${ws} and lower(n.project) = lower(${project}) and n.name = ${name} and n.forgotten_at is null`;
    return (r as Notebook) ?? null;
  }

  /** A notebook, or a refusal that lists the ones there are. */
  async read(ws: WorkspaceId, project: string, name: string): Promise<Notebook> {
    const n = await this.get(ws, project, name);
    if (n) return n;
    const names = (await this.list(ws, project)).map((x) => x.name);
    throw new MemoryError(
      names.length ? `${project} has no notebook ${name}. It has: ${names.join(", ")}.` : `${project} has no memory yet. Start it with memory_write ${INDEX} and if_version "new".`,
      404,
    );
  }

  /** Forgotten notebooks people can still restore, most recently forgotten first. */
  async forgotten(ws: WorkspaceId, project: string): Promise<ForgottenNotebook[]> {
    await this.purge(ws);
    const rows = await this.db.in(ws)`
      select n.id::int as id, n.name, n.title, n.description, octet_length(n.text)::int as size, n.forgotten_at, n.forgotten_reason as reason,
             coalesce(k.label, u.login) as by, n.forgotten_at + make_interval(days => ${FORGET_DAYS}) as restorable_until
      from memory_notebooks n left join api_keys k on k.id = n.forgotten_by_key left join users u on u.id = n.forgotten_by_user
      where n.workspace_id = ${ws} and lower(n.project) = lower(${project}) and n.forgotten_at is not null
      order by n.forgotten_at desc`;
    return rows as ForgottenNotebook[];
  }

  /** A live notebook's changes, newest first. Changes older than the workspace's history are hidden, except the latest. */
  async changes(ws: WorkspaceId, project: string, name: string): Promise<MemoryChange[]> {
    const n = await this.read(ws, project, name);
    const cutoff = await this.seam.historyCutoff(ws);
    const rows: (MemoryChange & { n: number })[] = await this.db.in(ws)`
      select c.kind, c.reason, coalesce(k.label, u.login) as by, c.created_at, octet_length(c.text)::int as size,
             row_number() over (order by c.created_at desc, c.id desc)::int as n
      from memory_changes c join memory_notebooks m on m.id = c.notebook_id
      left join api_keys k on k.id = c.by_key left join users u on u.id = c.by_user
      where c.workspace_id = ${ws} and m.workspace_id = ${ws} and lower(m.project) = lower(${n.project}) and m.name = ${name} and m.forgotten_at is null
      order by c.created_at desc, c.id desc limit 200`;
    return rows.filter((r) => r.n === 1 || !cutoff || new Date(r.created_at) >= cutoff).map(({ n: _, ...r }) => r);
  }

  /**
   * What an agent gets when its session starts in a project: the rules, then the index. The text is the same
   * whether the MCP server sends it or the Claude Code plugin's start hook asks for it.
   */
  async sessionText(ws: WorkspaceId, rawProject: string, site: string, maxChars = Infinity): Promise<string> {
    const project = await this.resolve(ws, rawProject);
    const index = await this.get(ws, project, INDEX);
    const notebooks = (await this.list(ws, project)).filter((n) => n.name !== INDEX).length;
    const head = `# Project memory: ${project}\n\nThis session's project is "${project}". Its memory is kept on ${site} and read and changed with the memory_* tools (pass project "${project}").`;
    const body = index
      ? `## ${INDEX} (version ${index.version}${notebooks ? `, ${notebooks} notebook${notebooks === 1 ? "" : "s"}` : ""})\n\n${index.text.trim()}`
      : `## ${INDEX}\n\nNo memory yet. When you learn something a later session should know, start it: memory_write ${INDEX} with if_version "new", then a notebook for the subject.`;
    const whole = `${head}\n\n${MEMORY_RULES}\n\n${body}`;
    if (whole.length <= maxChars || !index) return whole;
    // Some clients cut long start text without saying where (Claude Code keeps about 4,000 characters of an MCP
    // server's instructions). Better no index than half of one: point at it instead.
    return `${head}\n\n${MEMORY_RULES}\n\n## ${INDEX}\n\nIt is ${kb(bytes(index.text))}, too long to send here. Read it with memory_read ${INDEX} (project "${project}") before you start.`;
  }

  // ----- changing -----

  /** Creates a notebook (ifVersion "new") or replaces one whole. */
  write(ws: WorkspaceId, rawProject: unknown, rawName: unknown, text: unknown, ifVersion: unknown, actor: Actor): Promise<Saved> {
    return this.change(ws, rawProject, rawName, ifVersion, actor, "write", () => String(text ?? ""));
  }

  /** Replaces text that appears exactly once. */
  edit(ws: WorkspaceId, rawProject: unknown, rawName: unknown, oldText: unknown, newText: unknown, ifVersion: unknown, actor: Actor): Promise<Saved> {
    const find = String(oldText ?? "");
    const put = String(newText ?? "");
    if (!find) throw new MemoryError("Give old_text: the words to replace, exactly as they are in the notebook.");
    return this.change(ws, rawProject, rawName, ifVersion, actor, "edit", (current, name) => {
      const count = current.split(find).length - 1;
      if (count === 0) throw new MemoryError(`old_text isn't in ${name}. Read it again with memory_read and copy the words exactly.`);
      if (count > 1) throw new MemoryError(`old_text is in ${name} ${count} times. Include more of the text around it, so it is found once.`);
      return current.replace(find, () => put);
    });
  }

  /** Adds lines at the end. */
  append(ws: WorkspaceId, rawProject: unknown, rawName: unknown, text: unknown, ifVersion: unknown, actor: Actor): Promise<Saved> {
    const add = String(text ?? "").replace(/^\n+|\s+$/g, "");
    if (!add) throw new MemoryError("Give the text to add.");
    return this.change(ws, rawProject, rawName, ifVersion, actor, "append", (current) => `${current.replace(/\s+$/, "")}\n${add}\n`);
  }

  /** Every save goes through here: the checks, the version check, the change record, storage. */
  private async change(
    ws: WorkspaceId,
    rawProject: unknown,
    rawName: unknown,
    rawIfVersion: unknown,
    actor: Actor,
    kind: "write" | "edit" | "append",
    next: (current: string, name: string) => string,
  ): Promise<Saved> {
    const name = memoryName(rawName);
    const project = await this.resolve(ws, rawProject);
    const ifVersion = String(rawIfVersion ?? "").trim();
    if (!ifVersion) {
      throw new MemoryError(
        kind === "write"
          ? `Pass if_version: "new" to create ${name}, or the version memory_read gave you to replace it.`
          : `Pass if_version: the version memory_read gave you for ${name}. A change made without reading first could undo someone else's.`,
      );
    }
    const isNew = ifVersion.toLowerCase() === "new";
    if (isNew && kind !== "write") throw new MemoryError(`${name} must exist to ${kind} it. Create it with memory_write and if_version "new".`);

    const existing = await this.get(ws, project, name);
    if (isNew && existing) throw this.stale(`${name} already exists in ${project}`, existing);
    if (!isNew && !existing) {
      throw new MemoryError(`${project} has no notebook ${name} to change. Create it with memory_write and if_version "new".`, 404);
    }
    if (existing && existing.version !== ifVersion) throw this.stale(`${name} changed since you read it`, existing);

    const text = next(existing?.text ?? "", name);
    const meta = this.check(name, text);
    const size = bytes(text);
    await this.seam.check(ws, { kind: "storage.add", bytes: size });

    const version = newVersion();
    const by = { key: actor.keyId ?? null, user: actor.userId ?? null };
    const saved = await this.db.in(ws).begin(async (tx) => {
      if (existing) {
        const [r] = await tx`
          update memory_notebooks set text = ${text}, title = ${meta.title}, description = ${meta.description}, version = ${version},
                 updated_at = now(), updated_by_key = ${by.key}, updated_by_user = ${by.user}
          where workspace_id = ${ws} and lower(project) = lower(${project}) and name = ${name} and forgotten_at is null and version = ${ifVersion}
          returning id`;
        if (!r) return null;
        await this.record(tx, ws, r.id, kind, text, null, by);
        return r;
      }
      const [r] = await tx`
        insert into memory_notebooks (workspace_id, project, name, title, description, text, version, updated_by_key, updated_by_user)
        values (${ws}, ${project}, ${name}, ${meta.title}, ${meta.description}, ${text}, ${version}, ${by.key}, ${by.user})
        on conflict do nothing returning id`;
      if (!r) return null;
      await this.record(tx, ws, r.id, "create", text, null, by);
      return r;
    });
    if (!saved) {
      // Someone saved between our read and our write.
      const now = await this.get(ws, project, name);
      if (now) throw this.stale(`${name} changed since you read it`, now);
      throw new MemoryError(`${name} was forgotten meanwhile. Read the index again.`, 409);
    }
    this.seam.emit({ type: "usage.changed", ws });

    const notices: string[] = [];
    if (name !== INDEX && size > NOTEBOOK_WARN) notices.push(`${name} is ${kb(size)}, over ${NOTEBOOK_WARN / 1024} KB: split it by subject soon, one notebook each.`);
    if (name !== INDEX && !existing) {
      const index = await this.get(ws, project, INDEX);
      if (!index || !linesFor(index.text, name).length) {
        notices.push(`Add ${name} to ${INDEX} now, one line: - [${meta.title}](${name}): ${meta.description}`);
      }
    }
    return { project, name, version, size, created: !existing, notices };
  }

  /** The checks every saved text passes. */
  private check(name: string, text: string): { title: string | null; description: string | null } {
    if (!text.trim()) throw new MemoryError(`${name} would be empty. To remove a notebook, use memory_forget with a reason.`);
    const size = bytes(text);
    const secret = looksSecret(text);
    if (secret) throw new MemoryError(`That looks like ${secret}. Memory is readable by the whole workspace, so never save secrets: say where the secret is kept instead (an environment variable's name, a vault path).`);
    if (name === INDEX) {
      if (size > INDEX_LIMIT) {
        throw new MemoryError(`${INDEX} would be ${kb(size)}, over its ${INDEX_LIMIT / 1024} KB limit: it starts every session. Move detail into notebooks and keep one line each here.`, 413);
      }
      return { title: null, description: null };
    }
    if (size > NOTEBOOK_LIMIT) {
      throw new MemoryError(`${name} would be ${kb(size)}, over the ${NOTEBOOK_LIMIT / 1024} KB limit. Split it by subject into smaller notebooks, each with its own line in ${INDEX}.`, 413);
    }
    return readFrontMatter(name, text);
  }

  private stale(what: string, now: Notebook): MemoryError {
    return new MemoryError(
      `${what} (${now.by ?? "someone"}, ${ago(now.updated_at)}). Here is its current text, version ${now.version}: merge your change into it and save again with that version.`,
      409,
      { text: now.text, version: now.version, by: now.by, updated_at: now.updated_at },
    );
  }

  private async record(tx: TransactionSQL, ws: WorkspaceId, notebook: unknown, kind: string, text: string | null, reason: string | null, by: { key: number | null; user: number | null }) {
    await tx`insert into memory_changes (workspace_id, notebook_id, kind, text, reason, by_key, by_user)
             values (${ws}, ${notebook}, ${kind}, ${text}, ${reason}, ${by.key}, ${by.user})`;
  }

  /**
   * Hides a notebook from agents and takes its lines out of the index, in one step. People can restore it for
   * FORGET_DAYS days. The index itself can't be forgotten.
   */
  async forget(ws: WorkspaceId, rawProject: unknown, rawName: unknown, rawReason: unknown, rawIfVersion: unknown, actor: Actor): Promise<{ project: string; name: string; index_version: string | null; restorable_until: Date }> {
    const name = memoryName(rawName);
    const project = await this.resolve(ws, rawProject);
    if (name === INDEX) throw new MemoryError(`${INDEX} can't be forgotten: it is the project's index. Rewrite it shorter with memory_write instead.`);
    const reason = String(rawReason ?? "").trim().slice(0, REASON_MAX);
    if (!reason) throw new MemoryError("Give a reason: what was wrong, or why it no longer applies. People see it when deciding whether to restore it.");
    const ifVersion = String(rawIfVersion ?? "").trim();
    const n = await this.get(ws, project, name);
    if (!n) throw new MemoryError(`${project} has no notebook ${name}.`, 404);
    if (!ifVersion) throw new MemoryError(`Pass if_version: the version memory_read gave you for ${name}.`);
    if (n.version !== ifVersion) throw this.stale(`${name} changed since you read it`, n);
    const by = { key: actor.keyId ?? null, user: actor.userId ?? null };
    const out = await this.db.in(ws).begin(async (tx) => {
      const [index] = (await tx`
        select id, text, version from memory_notebooks
        where workspace_id = ${ws} and lower(project) = lower(${project}) and name = ${INDEX} and forgotten_at is null for update`) as { id: unknown; text: string; version: string }[];
      const lines = index ? linesFor(index.text, name) : [];
      const [r] = await tx`
        update memory_notebooks set forgotten_at = now(), forgotten_reason = ${reason}, forgotten_by_key = ${by.key}, forgotten_by_user = ${by.user},
               index_line = ${lines.length ? lines.join("\n") : null}
        where workspace_id = ${ws} and lower(project) = lower(${project}) and name = ${name} and forgotten_at is null and version = ${ifVersion}
        returning id, forgotten_at`;
      if (!r) return null;
      await this.record(tx, ws, r.id, "forget", null, reason, by);
      let indexVersion = index?.version ?? null;
      if (index && lines.length) {
        const drop = new Set(lines);
        const text = index.text
          .split("\n")
          .filter((l) => !drop.has(l))
          .join("\n");
        indexVersion = newVersion();
        await tx`update memory_notebooks set text = ${text}, version = ${indexVersion}, updated_at = now(), updated_by_key = ${by.key}, updated_by_user = ${by.user} where id = ${index.id}`;
        await this.record(tx, ws, index.id, "edit", text, `${name} forgotten`, by);
      }
      return { forgotten_at: r.forgotten_at as Date, indexVersion };
    });
    if (!out) {
      const now = await this.get(ws, project, name);
      if (now) throw this.stale(`${name} changed since you read it`, now);
      throw new MemoryError(`${name} was already forgotten.`, 404);
    }
    return { project, name, index_version: out.indexVersion, restorable_until: new Date(new Date(out.forgotten_at).getTime() + FORGET_DAYS * 86_400_000) };
  }

  /** Brings a forgotten notebook back, with its index line when the index has room. */
  async restore(ws: WorkspaceId, rawProject: unknown, id: number, actor: Actor): Promise<{ project: string; name: string; version: string; index_line_restored: boolean }> {
    const project = await this.resolve(ws, rawProject);
    await this.purge(ws);
    const by = { key: actor.keyId ?? null, user: actor.userId ?? null };
    return this.db.in(ws).begin(async (tx) => {
      const [n] = (await tx`
        select id, name, text, index_line from memory_notebooks
        where workspace_id = ${ws} and lower(project) = lower(${project}) and id = ${id} and forgotten_at is not null for update`) as (Row & { index_line: string | null })[];
      if (!n) throw new MemoryError(`Nothing forgotten in ${project} with that id: it may have been restored already, or kept past ${FORGET_DAYS} days.`, 404);
      const [live] = await tx`select 1 from memory_notebooks where workspace_id = ${ws} and lower(project) = lower(${project}) and name = ${n.name} and forgotten_at is null`;
      if (live) throw new MemoryError(`${project} already has a notebook named ${n.name}. Forget or rename that one first.`, 409);
      const version = newVersion();
      await tx`update memory_notebooks set forgotten_at = null, forgotten_reason = null, forgotten_by_key = null, forgotten_by_user = null, index_line = null,
                      version = ${version}, updated_at = now(), updated_by_key = ${by.key}, updated_by_user = ${by.user}
               where id = ${n.id}`;
      await this.record(tx, ws, n.id, "restore", n.text, null, by);
      let restored = false;
      if (n.index_line) {
        const [index] = (await tx`
          select id, text from memory_notebooks where workspace_id = ${ws} and lower(project) = lower(${project}) and name = ${INDEX} and forgotten_at is null for update`) as { id: unknown; text: string }[];
        if (index && !linesFor(index.text, n.name).length) {
          const text = `${index.text.replace(/\s+$/, "")}\n${n.index_line}\n`;
          if (bytes(text) <= INDEX_LIMIT) {
            await tx`update memory_notebooks set text = ${text}, version = ${newVersion()}, updated_at = now(), updated_by_key = ${by.key}, updated_by_user = ${by.user} where id = ${index.id}`;
            await this.record(tx, ws, index.id, "edit", text, `${n.name} restored`, by);
            restored = true;
          }
        }
      }
      return { project, name: n.name, version, index_line_restored: restored };
    });
  }

  /** Deletes notebooks forgotten more than FORGET_DAYS days ago. Cheap: runs as memory is listed. */
  private async purge(ws: WorkspaceId): Promise<void> {
    const gone = await this.db.in(ws)`
      delete from memory_notebooks where workspace_id = ${ws} and forgotten_at < now() - make_interval(days => ${FORGET_DAYS}) returning id`;
    if (gone.length) this.seam.emit({ type: "usage.changed", ws });
  }
}
