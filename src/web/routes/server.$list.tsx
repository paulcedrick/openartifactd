import { createFileRoute } from "@tanstack/react-router";
import { ServerListScreen } from "@/pages/server";
import { serverListData } from "@/server/data";
import { serverSearch } from "@/lib/search";
import { title } from "@/lib/title";

/** A list screen the server's extension adds (a waitlist, say); "Not found" for any other address. */
export const Route = createFileRoute("/server/$list")({
  validateSearch: serverSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ params, deps }) => serverListData({ data: { id: params.list, search: deps } }),
  head: ({ loaderData }) => title(loaderData, loaderData ? `${loaderData.label} · Server` : "Server"),
  component: () => <ServerListScreen {...Route.useLoaderData()} />,
});
