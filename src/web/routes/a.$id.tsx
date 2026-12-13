import { createFileRoute } from "@tanstack/react-router";
import Viewer from "@/pages/viewer";
import { viewerData } from "@/server/data";
import { viewerSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/a/$id")({
  validateSearch: viewerSearch,
  // The slide changes as people present; only the version needs the page's data again.
  loaderDeps: ({ search }) => ({ v: search.v }),
  loader: ({ params, deps }) => viewerData({ data: { id: params.id, search: deps } }),
  head: ({ loaderData }) => title(loaderData, loaderData?.artifact.title),
  component: () => <Viewer {...Route.useLoaderData()} slide={Route.useSearch().slide} />,
});
