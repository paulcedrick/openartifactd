import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";

/**
 * Links that stay in the app: the router swaps the screen without a page load, and hovering one
 * loads the next screen's data ahead of the click.
 */
type AnchorProps = Omit<ComponentProps<"a">, "href" | "ref">;

export function PageLink({ id, version, ...rest }: AnchorProps & { id: string; version?: number }) {
  return <Link to="/a/$id" params={{ id }} search={version ? { v: version } : {}} {...rest} />;
}

export function ProjectLink({ name, ...rest }: AnchorProps & { name: string | null }) {
  return name === null ? <Link to="/no-project" {...rest} /> : <Link to="/p/$project" params={{ project: name }} {...rest} />;
}

/** A link to the current screen with other search params: filters, sort and paging. */
export function SearchLink({ search, ...rest }: AnchorProps & { search: Record<string, unknown>; disabled?: boolean; resetScroll?: boolean }) {
  return <Link to="." search={search as never} {...rest} />;
}
