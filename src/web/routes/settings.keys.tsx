import { createFileRoute } from "@tanstack/react-router";
import Keys from "@/pages/keys";
import { keysData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/settings/keys")({
  loader: () => keysData(),
  head: ({ loaderData }) => title(loaderData, "API keys"),
  component: () => <Keys {...Route.useLoaderData()} />,
});
