import { createFileRoute } from "@tanstack/react-router";
import WorkspaceSettings from "@/pages/workspace-settings";
import { workspaceData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/settings/workspace")({
  loader: () => workspaceData(),
  head: ({ loaderData }) => title(loaderData, "Workspace"),
  component: () => <WorkspaceSettings {...Route.useLoaderData()} />,
});
