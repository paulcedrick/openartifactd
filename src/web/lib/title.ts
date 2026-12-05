import type { Shell } from "@/types";

/** The document title for a screen: "Page · site", or just the site. */
export function title(data: { shell: Shell } | undefined, page: string | undefined) {
  const site = data?.shell.site.name ?? "openartifactd";
  return { meta: [{ title: page ? `${page} · ${site}` : site }] };
}
