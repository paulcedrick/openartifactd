import { createFileRoute } from "@tanstack/react-router";
import Usage from "@/pages/usage";
import { usageData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/settings/usage")({
  loader: () => usageData(),
  head: ({ loaderData }) => title(loaderData, "Usage"),
  component: () => <Usage {...Route.useLoaderData()} />,
});
