import { createFileRoute } from "@tanstack/react-router";
import NewWorkspace from "@/pages/new-workspace";
import { newWorkspaceData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/workspaces/new")({
  loader: () => newWorkspaceData(),
  head: ({ loaderData }) => title(loaderData, "New workspace"),
  component: () => <NewWorkspace {...Route.useLoaderData()} />,
});
