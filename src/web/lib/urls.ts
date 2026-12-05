/** Links as plain strings, for the ⌘K menu and new tabs. In the screens, use the components in components/links.tsx. */
export const projectHref = (name: string | null) => (name === null ? "/no-project" : `/p/${encodeURIComponent(name)}`);
export const pageHref = (id: string, version?: number) => `/a/${id}${version ? `?v=${version}` : ""}`;

/** Query string from a record; empty values and empty lists are left out, lists repeat the key. */
export function query(params: Record<string, string | string[] | number | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
    else p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** Grid or list, remembered per screen in a cookie so the server renders the same choice. */
export type Layout = "grid" | "list";
export const layoutCookie = (screen: string) => `oa_layout_${screen}`;
export function saveLayout(screen: string, v: Layout) {
  document.cookie = `${layoutCookie(screen)}=${v}; path=/; max-age=31536000; samesite=lax`;
}
export function readLayout(screen: string): Layout | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${layoutCookie(screen)}=(grid|list)`));
  return (m?.[1] as Layout | undefined) ?? null;
}
