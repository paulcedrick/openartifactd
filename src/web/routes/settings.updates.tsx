import { createFileRoute } from "@tanstack/react-router";
import Updates from "@/pages/updates";
import { updatesData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/settings/updates")({
  loader: () => updatesData(),
  head: ({ loaderData }) => title(loaderData, "Updates"),
  component: () => <Updates {...Route.useLoaderData()} />,
});
