import { createFileRoute } from "@tanstack/react-router";
import ProjectPage from "@/pages/project";
import { projectData } from "@/server/data";
import { projectSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/no-project")({
  validateSearch: projectSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => projectData({ data: { name: null, search: deps } }),
  head: ({ loaderData }) => title(loaderData, "No project"),
  component: () => <ProjectPage {...Route.useLoaderData()} />,
});
