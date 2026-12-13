import { createFileRoute } from "@tanstack/react-router";
import TagPage from "@/pages/tag";
import { tagData } from "@/server/data";
import { tagSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/t/$tag")({
  validateSearch: tagSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ params, deps }) => tagData({ data: { tag: params.tag, search: deps } }),
  head: ({ loaderData, params }) => title(loaderData, `#${params.tag}`),
  component: () => <TagPage {...Route.useLoaderData()} />,
});
