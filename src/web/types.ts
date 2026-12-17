import type { When } from "./lib/format";

/** What every screen gets: who is signed in, the site, and the server's clock (so times match after hydration). */
export type Shell = {
  /** `terms` and `privacy`: links the server's extension gives, shown under the sign-in forms. */
  site: { name: string; appUrl: string; version: string; terms?: string | null; privacy?: string | null; /** The extension tracks errors: the screens send theirs. */ reportErrors?: boolean };
  /** Where "Billing" leads, for the workspace's owners and admins, when the server's extension gives it. */
  billing?: string | null;
  user: {
    login: string;
    name: string | null;
    avatar_url: string | null;
    /** A server admin: updates and the setup check. */
    admin: boolean;
    /** May open the Server area: every workspace and person on the server. */
    superadmin: boolean;
    /** May manage the workspace's people: an owner or admin of it. */
    manage: boolean;
  } | null;
  /** With many workspaces: the one the person works in and the others they belong to. Null on a one-workspace server. */
  workspace: { current: string | null; list: { id: number; name: string }[] } | null;
  /** The workspace's projects for the sidebar, most recently active first; name null is the pages with no project. */
  projects: { name: string | null; pages: number }[];
  /** A newer release on the server's channel. Only admins get it. */
  update: { version: string; url: string } | null;
  now: number;
};

/** page: HTML files; doc: a live block document; deck: slides; markdown: a .md file shown as a reading page. */
export type Kind = "page" | "doc" | "deck" | "markdown";

/** Dates become strings in JSON; page props use these shapes. */
export type Page = {
  id: string;
  kind: Kind;
  title: string;
  summary: string;
  project: string | null;
  tags: string[];
  latest_version: number;
  agent: string | null;
  by: string | null;
  created_at: When;
  updated_at: When;
  /** With a search: the page text around the words found, matches between ⟦ and ⟧. */
  snippet?: string | null;
};

export type ProjectInfo = {
  name: string | null;
  pages: number;
  versions: number;
  updated_at: When;
  agents: string[];
  recent: { id: string; kind: Kind; title: string; latest_version: number; updated_at: When; by: string | null }[];
};

export type Change = { id: string; title: string; project: string | null; version: number; note: string | null; by: string | null; created_at: When };

export type Facets = { total: number; noProject: number; projects: [string, number][]; agents: [string, number][]; tags: [string, number][]; kinds: [Kind, number][] };

export type Sort = "updated" | "created" | "oldest" | "title" | "relevance";
