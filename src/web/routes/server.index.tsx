import { createFileRoute } from "@tanstack/react-router";
import { ServerOverviewScreen } from "@/pages/server";
import { serverOverviewData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/server/")({
  loader: () => serverOverviewData(),
  head: ({ loaderData }) => title(loaderData, "Server"),
  component: () => <ServerOverviewScreen {...Route.useLoaderData()} />,
});
