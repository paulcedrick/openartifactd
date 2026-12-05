import type { Db } from "./db.ts";
import { newArtifactId } from "./crypto.ts";
import { fileKey, type Storage } from "./storage.ts";

export type Actor = { keyId?: number; userId?: number };

export type UploadFile = { path: string; data: Uint8Array };

export type PublishInput = {
  /** Set to add a new version to an existing artifact. */
  id?: string;
  title?: string;
  project?: string | null;
  tags?: string[];
  note?: string | null;
  files: UploadFile[];
};

export type FileInfo = { path: string; size: number; type: string };

export type Artifact = {
  id: string;
  title: string;
  summary: string;
  project: string | null;
  tags: string[];
  latest_version: number;
  agent: string | null;
  created_at: Date;
  updated_at: Date;
};

export type Version = {
  version: number;
  entry: string;
  files: FileInfo[];
  total_bytes: number;
  note: string | null;
  agent: string | null;
  user_login: string | null;
  created_at: Date;
};

/** A row in page listings: `by` is whoever published the latest version. */
export type ListedArtifact = Artifact & { by: string | null };

export type SearchFilter = {
  q?: string;
  projects?: string[];
  /** Include pages that have no project (alone, or alongside `projects`). */
  noProject?: boolean;
  agents?: string[];
  tags?: string[];
  sort?: "updated" | "created" | "title";
  limit?: number;
  offset?: number;
};

export type RecentPage = { id: string; title: string; latest_version: number; updated_at: Date; by: string | null };

export type ProjectSummary = {
  /** null: pages published without a project. */
  name: string | null;
  pages: number;
  versions: number;
  updated_at: Date;
  agents: string[];
  recent: RecentPage[];
};

export type Change = { id: string; title: string; project: string | null; version: number; note: string | null; by: string | null; created_at: Date };

export type AgentSummary = {
  id: number;
  label: string;
  prefix: string;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
  created_by: string | null;
  pages: number;
  versions: number;
  projects: string[];
  last_published: Date | null;
  latest: { id: string; title: string; project: string | null; created_at: Date }[];
};

export type Facets = {
  total: number;
  noProject: number;
  projects: [string, number][];
  agents: [string, number][];
  tags: [string, number][];
};

export class PublishError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 413 = 400) {
    super(message);
  }
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

export const typeFor = (path: string) => TYPES[path.split(".").pop()!.toLowerCase()];

const MAX_FILES = 200;
const PATH_RE = /^(?!.*\.\.)(?!\/)[A-Za-z0-9._\-/ ]{1,200}$/;

export function normalizeTags(tags: string[] | undefined): string[] {
  return [...new Set((tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
}

function pickEntry(files: UploadFile[]): string {
  const html = files.filter((f) => /\.html?$/i.test(f.path));
  const index = html.find((f) => /^index\.html?$/i.test(f.path));
  const entry = index ?? (html.length ? html.sort((a, b) => a.path.length - b.path.length)[0] : undefined);
  if (!entry) throw new PublishError("Include at least one .html file.");
  return entry.path;
}

/** A plain-text teaser for index cards: meta description, else the first words of the page. */
export function summarize(html: string): string {
  // The closing quote must match the opening one, so an apostrophe inside "…" doesn't end the text.
  const meta = html.match(/<meta[^>]+name=["']description["'][^>]*content=(["'])([\s\S]*?)\1/i)?.[2];
  const body = (meta ?? html.replace(/<(script|style|title|head)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  return body.length > 220 ? body.slice(0, 217).trimEnd() + "…" : body;
}

export function titleFromHtml(html: string): string | undefined {
  return html.match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1]?.trim() || undefined;
}

export class Artifacts {
  constructor(
    private db: Db,
    private storage: Storage,
    private maxBytes: number,
  ) {}

  validate(files: UploadFile[]): { entry: string; infos: FileInfo[]; total: number } {
    if (!files.length) throw new PublishError("No files. Send the HTML in `html` or as files.");
    if (files.length > MAX_FILES) throw new PublishError(`Too many files (limit ${MAX_FILES}).`);
    const seen = new Set<string>();
    let total = 0;
    const infos = files.map((f) => {
      const path = f.path.replace(/^\.\//, "");
      if (!PATH_RE.test(path)) throw new PublishError(`Bad file path: ${f.path}`);
      if (seen.has(path)) throw new PublishError(`Duplicate file path: ${path}`);
      seen.add(path);
      const type = typeFor(path);
      if (!type) throw new PublishError(`File type not allowed: ${path}. Use HTML, CSS, JS, JSON, images or fonts.`);
      total += f.data.byteLength;
      f.path = path;
      return { path, size: f.data.byteLength, type };
    });
    if (total > this.maxBytes) {
      throw new PublishError(`Too large: ${(total / 1048576).toFixed(1)} MB (limit ${this.maxBytes / 1048576} MB).`, 413);
    }
    return { entry: pickEntry(files), infos, total };
  }

  async publish(input: PublishInput, actor: Actor): Promise<{ id: string; version: number; created: boolean }> {
    const { entry, infos, total } = this.validate(input.files);
    const entryHtml = new TextDecoder().decode(input.files.find((f) => f.path === entry)!.data);
    const summary = summarize(entryHtml);
    const tags = input.tags === undefined ? undefined : normalizeTags(input.tags);

    let id = input.id?.toLowerCase();
    let version = 1;
    let created = false;

    if (id) {
      const [row] = await this.db`select latest_version from artifacts where id = ${id}`;
      if (!row) throw new PublishError(`No artifact with id ${id}.`, 404);
      version = row.latest_version + 1;
    } else {
      const title = input.title?.trim() || titleFromHtml(entryHtml);
      if (!title) throw new PublishError("A title is required.");
      id = newArtifactId();
      created = true;
      input.title = title;
    }

    // Upload first: a failed upload leaves no row pointing at missing files.
    for (const f of input.files) await this.storage.put(fileKey(id, version, f.path), f.data, typeFor(f.path)!);

    await this.db.begin(async (tx) => {
      if (created) {
        await tx`insert into artifacts (id, title, summary, project, tags, created_by_key, created_by_user)
                 values (${id}, ${input.title!}, ${summary}, ${input.project?.trim() || null}, ${tx.array(tags ?? [], "text")},
                         ${actor.keyId ?? null}, ${actor.userId ?? null})`;
      } else {
        const [row] = await tx`select latest_version from artifacts where id = ${id} for update`;
        if (row.latest_version + 1 !== version) throw new PublishError("Someone published a version at the same time. Try again.");
        await tx`update artifacts set
                   latest_version = ${version},
                   summary = ${summary},
                   title = coalesce(${input.title?.trim() || null}, title),
                   project = case when ${input.project !== undefined} then ${input.project?.trim() || null} else project end,
                   tags = coalesce(${tags ? tx.array(tags, "text") : null}::text[], tags),
                   updated_at = now()
                 where id = ${id}`;
      }
      await tx`insert into versions (artifact_id, version, entry, files, total_bytes, note, published_by_key, published_by_user)
               values (${id}, ${version}, ${entry}, ${infos}, ${total}, ${input.note?.trim() || null},
                       ${actor.keyId ?? null}, ${actor.userId ?? null})`;
    });

    return { id: id!, version, created };
  }

  /** Simple listing for the API and MCP: one value per filter. */
  async list(f: { q?: string; project?: string; agent?: string; tag?: string; limit?: number } = {}): Promise<Artifact[]> {
    const { items } = await this.search({
      q: f.q,
      projects: f.project ? [f.project] : undefined,
      agents: f.agent ? [f.agent] : undefined,
      tags: f.tag ? [f.tag] : undefined,
      limit: f.limit,
    });
    return items;
  }

  /**
   * Listing for the web UI. Values within one filter are alternatives (any of these projects);
   * different filters must all match. `by` is whoever published the latest version.
   */
  async search(f: SearchFilter = {}): Promise<{ items: ListedArtifact[]; total: number }> {
    const q = f.q?.trim() ? `%${f.q.trim().replace(/[%_\\]/g, "\\$&")}%` : null;
    const arr = (x?: string[]) => (x?.length ? this.db.array(x, "text") : null);
    const limit = Math.min(Math.max(f.limit ?? 200, 1), 500);
    const rows = await this.db`
      select a.id, a.title, a.summary, a.project, a.tags, a.latest_version, k.label as agent,
             coalesce(vk.label, vu.login, k.label, u.login) as by, a.created_at, a.updated_at,
             count(*) over ()::int as total
      from artifacts a
        left join api_keys k on k.id = a.created_by_key
        left join users u on u.id = a.created_by_user
        left join versions v on v.artifact_id = a.id and v.version = a.latest_version
        left join api_keys vk on vk.id = v.published_by_key
        left join users vu on vu.id = v.published_by_user
      where (${q}::text is null or a.title ilike ${q} or a.summary ilike ${q} or a.project ilike ${q})
        and (${arr(f.projects)}::text[] is null or a.project = any(${arr(f.projects)}::text[])
             or (${f.noProject === true} and a.project is null))
        and (${!f.projects?.length && f.noProject === true} = false or a.project is null)
        and (${arr(f.agents)}::text[] is null or coalesce(k.label, u.login) = any(${arr(f.agents)}::text[]))
        and (${arr(f.tags)}::text[] is null or a.tags && ${arr(f.tags)}::text[])
      order by
        case when ${f.sort === "title"} then lower(a.title) end asc,
        case when ${f.sort === "created"} then a.created_at end desc,
        a.updated_at desc, a.id
      limit ${limit} offset ${Math.max(f.offset ?? 0, 0)}`;
    const total = rows[0]?.total ?? (f.offset ? (await this.search({ ...f, offset: 0, limit: 1 })).total : 0);
    return { items: rows.map(({ total: _, ...r }: ListedArtifact & { total: number }) => r), total };
  }

  /** One summary per project, most recently active first. The project-less pages come as name null. */
  async projects(): Promise<ProjectSummary[]> {
    const rows = await this.db`
      select a.project as name, count(*)::int as pages, sum(a.latest_version)::int as versions,
             max(a.updated_at) as updated_at,
             coalesce(array_agg(distinct coalesce(k.label, u.login)) filter (where coalesce(k.label, u.login) is not null), '{}') as agents
      from artifacts a left join api_keys k on k.id = a.created_by_key left join users u on u.id = a.created_by_user
      group by a.project order by max(a.updated_at) desc`;
    const recent = await this.db`
      select * from (
        select a.id, a.title, a.project, a.latest_version, a.updated_at, coalesce(vk.label, vu.login) as by,
               row_number() over (partition by a.project order by a.updated_at desc) as n
        from artifacts a
          left join versions v on v.artifact_id = a.id and v.version = a.latest_version
          left join api_keys vk on vk.id = v.published_by_key
          left join users vu on vu.id = v.published_by_user
      ) x where n <= 3 order by updated_at desc`;
    return rows.map((p: Omit<ProjectSummary, "recent">) => ({
      ...p,
      recent: recent
        .filter((r: { project: string | null }) => r.project === p.name)
        .map((r: RecentPage & { n: number; project: string | null }) => ({ id: r.id, title: r.title, latest_version: r.latest_version, updated_at: r.updated_at, by: r.by })),
    }));
  }

  /** Newest versions first, across everything or within one project (null: pages with no project). */
  async changes(f: { project?: string | null; limit?: number } = {}): Promise<Change[]> {
    const scoped = f.project !== undefined;
    return this.db`
      select v.artifact_id as id, a.title, a.project, v.version, v.note, coalesce(k.label, u.login) as by, v.created_at
      from versions v join artifacts a on a.id = v.artifact_id
        left join api_keys k on k.id = v.published_by_key left join users u on u.id = v.published_by_user
      where (${!scoped} or a.project is not distinct from ${f.project ?? null}::text)
      order by v.created_at desc, v.version desc
      limit ${Math.min(Math.max(f.limit ?? 20, 1), 200)}`;
  }

  /** Per API key: what it published. Revoked keys come last. */
  async agents(): Promise<AgentSummary[]> {
    const keys = await this.db`
      select k.id, k.label, k.prefix, k.created_at, k.last_used_at, k.revoked_at, u.login as created_by,
             (select count(*) from artifacts a where a.created_by_key = k.id)::int as pages,
             (select count(*) from versions v where v.published_by_key = k.id)::int as versions,
             coalesce((select array_agg(distinct a.project) from versions v join artifacts a on a.id = v.artifact_id
                       where v.published_by_key = k.id and a.project is not null), '{}') as projects,
             (select max(v.created_at) from versions v where v.published_by_key = k.id) as last_published
      from api_keys k left join users u on u.id = k.created_by
      order by (k.revoked_at is not null), coalesce((select max(v.created_at) from versions v where v.published_by_key = k.id), k.created_at) desc`;
    const latest = await this.db`
      select * from (
        select x.*, row_number() over (partition by key_id order by created_at desc) as n from (
          select distinct on (v.published_by_key, a.id) v.published_by_key as key_id, a.id, a.title, a.project, v.created_at
          from versions v join artifacts a on a.id = v.artifact_id
          where v.published_by_key is not null
          order by v.published_by_key, a.id, v.created_at desc
        ) x
      ) y where n <= 3 order by created_at desc`;
    return keys.map((k: Omit<AgentSummary, "latest">) => ({
      ...k,
      latest: latest
        .filter((l: { key_id: number }) => Number(l.key_id) === Number(k.id))
        .map((l: { id: string; title: string; project: string | null; created_at: Date }) => ({ id: l.id, title: l.title, project: l.project, created_at: l.created_at })),
    }));
  }

  async get(id: string): Promise<(Artifact & { versions: Version[] }) | null> {
    const [a] = await this.db`
      select a.id, a.title, a.summary, a.project, a.tags, a.latest_version, k.label as agent, a.created_at, a.updated_at
      from artifacts a left join api_keys k on k.id = a.created_by_key where a.id = ${id.toLowerCase()}`;
    if (!a) return null;
    const versions = await this.db`
      select v.version, v.entry, v.files, v.total_bytes, v.note, k.label as agent, u.login as user_login, v.created_at
      from versions v left join api_keys k on k.id = v.published_by_key left join users u on u.id = v.published_by_user
      where v.artifact_id = ${a.id} order by v.version desc`;
    return { ...a, versions };
  }

  /** Counts for filter lists. With a project (null: no project), agents and tags are counted inside it. */
  async facets(scope: { project?: string | null } = {}): Promise<Facets> {
    const scoped = scope.project !== undefined;
    const p = scope.project ?? null;
    const [{ n }] = await this.db`select count(*)::int as n from artifacts a where (${!scoped} or a.project is not distinct from ${p}::text)`;
    const projects = await this.db`select project as k, count(*)::int as n from artifacts where project is not null group by 1 order by 1`;
    const [{ none }] = await this.db`select count(*)::int as none from artifacts where project is null`;
    const agents = await this.db`
      select coalesce(k.label, u.login) as k, count(*)::int as n
      from artifacts a left join api_keys k on k.id = a.created_by_key left join users u on u.id = a.created_by_user
      where coalesce(k.label, u.login) is not null and (${!scoped} or a.project is not distinct from ${p}::text)
      group by 1 order by 2 desc, 1`;
    const tags = await this.db`
      select t as k, count(*)::int as n from artifacts a, unnest(a.tags) t
      where (${!scoped} or a.project is not distinct from ${p}::text)
      group by 1 order by 2 desc, 1 limit 30`;
    const pairs = (rows: { k: string; n: number }[]) => rows.map((r) => [r.k, r.n] as [string, number]);
    return { total: n, noProject: none, projects: pairs(projects), agents: pairs(agents), tags: pairs(tags) };
  }
}
