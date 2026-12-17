import { createFileRoute } from "@tanstack/react-router";
import { ServerWorkspacesScreen } from "@/pages/server";
import { serverWorkspacesData } from "@/server/data";
import { serverSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/server/workspaces")({
  validateSearch: serverSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => serverWorkspacesData({ data: deps }),
  head: ({ loaderData }) => title(loaderData, "Workspaces · Server"),
  component: () => <ServerWorkspacesScreen {...Route.useLoaderData()} />,
});
