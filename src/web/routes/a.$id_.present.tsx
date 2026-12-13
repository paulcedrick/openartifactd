import { createFileRoute } from "@tanstack/react-router";
import Presenter from "@/pages/presenter";
import { viewerData } from "@/server/data";
import { viewerSearch } from "@/lib/search";
import { title } from "@/lib/title";

// The presenter window for a deck: opened from the viewer (S), kept in step with it over a BroadcastChannel.
export const Route = createFileRoute("/a/$id_/present")({
  validateSearch: viewerSearch,
  loaderDeps: ({ search }) => ({ v: search.v }),
  loader: ({ params, deps }) => viewerData({ data: { id: params.id, search: deps } }),
  head: ({ loaderData }) => title(loaderData, loaderData ? `Presenter: ${loaderData.artifact.title}` : undefined),
  component: () => <Presenter {...Route.useLoaderData()} slide={Route.useSearch().slide} />,
});
