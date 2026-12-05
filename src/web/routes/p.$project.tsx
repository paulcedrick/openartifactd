import { createFileRoute } from "@tanstack/react-router";
import ProjectPage from "@/pages/project";
import { projectData } from "@/server/data";
import { projectSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/p/$project")({
  validateSearch: projectSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ params, deps }) => projectData({ data: { name: params.project, search: deps } }),
  head: ({ loaderData, params }) => title(loaderData, params.project),
  component: () => <ProjectPage {...Route.useLoaderData()} />,
});
