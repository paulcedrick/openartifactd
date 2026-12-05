import { createFileRoute } from "@tanstack/react-router";
import Agents from "@/pages/agents";
import { agentsData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/agents")({
  loader: () => agentsData(),
  head: ({ loaderData }) => title(loaderData, "Agents"),
  component: () => <Agents {...Route.useLoaderData()} />,
});
