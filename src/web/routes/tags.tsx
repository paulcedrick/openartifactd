import { createFileRoute } from "@tanstack/react-router";
import TagsPage from "@/pages/tags";
import { tagsData } from "@/server/data";
import { tagsSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/tags")({
  validateSearch: tagsSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => tagsData({ data: deps }),
  head: ({ loaderData }) => title(loaderData, "Tags"),
  component: () => <TagsPage {...Route.useLoaderData()} />,
});
