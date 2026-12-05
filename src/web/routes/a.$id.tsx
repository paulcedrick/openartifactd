import { createFileRoute } from "@tanstack/react-router";
import Viewer from "@/pages/viewer";
import { viewerData } from "@/server/data";
import { viewerSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/a/$id")({
  validateSearch: viewerSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ params, deps }) => viewerData({ data: { id: params.id, search: deps } }),
  head: ({ loaderData }) => title(loaderData, loaderData?.artifact.title),
  component: () => <Viewer {...Route.useLoaderData()} />,
});
