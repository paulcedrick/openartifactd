import type { Sort } from "@/types";

/**
 * Typed search params for each route. The router hands these the plain query (see router.tsx), and
 * the server functions run the same checks on what the browser sends them.
 */
type Raw = Record<string, unknown>;
const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const text = (v: unknown) => {
  const s = one(v);
  return typeof s === "string" && s.trim() ? s.trim() : undefined;
};
const many = (v: unknown, lower = false) => {
  const xs = (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);
  const out = [...new Set(lower ? xs.map((x) => x.toLowerCase()) : xs)];
  return out.length ? out : undefined;
};
const count = (v: unknown) => {
  const n = Math.floor(Number(one(v)));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const SORTS_OK = ["updated", "created", "title", "relevance"];
const sortOf = (v: unknown): Sort | undefined => (SORTS_OK.includes(String(one(v))) ? (one(v) as Sort) : undefined);

export type HomeSort = "activity" | "name" | "pages";
export type HomeSearch = { sort?: Exclude<HomeSort, "activity"> };
export const homeSearch = (r: Raw): HomeSearch => {
  const s = one(r.sort);
  return s === "name" || s === "pages" ? { sort: s } : {};
};

export type ProjectSearch = { q?: string; agent?: string[]; tag?: string[]; sort?: Sort; changes?: number; offset?: number };
export const projectSearch = (r: Raw): ProjectSearch => ({
  q: text(r.q),
  agent: many(r.agent),
  tag: many(r.tag, true),
  sort: sortOf(r.sort),
  changes: count(r.changes),
  offset: count(r.offset),
});

export type EverythingSearch = { q?: string; kind?: ("page" | "doc")[]; project?: string[]; none?: boolean; agent?: string[]; tag?: string[]; sort?: Sort; offset?: number };
export const everythingSearch = (r: Raw): EverythingSearch => ({
  q: text(r.q),
  kind: many(r.kind)?.filter((k): k is "page" | "doc" => k === "page" || k === "doc"),
  project: many(r.project),
  none: one(r.none) === "1" || one(r.none) === true || undefined,
  agent: many(r.agent),
  tag: many(r.tag, true),
  sort: sortOf(r.sort),
  offset: count(r.offset),
});

export type ViewerSearch = { v?: number };
export const viewerSearch = (r: Raw): ViewerSearch => ({ v: count(r.v) });

export type LoginSearch = { next?: string };
export const loginSearch = (r: Raw): LoginSearch => ({ next: text(r.next) });
