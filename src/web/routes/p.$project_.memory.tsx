import { createFileRoute } from "@tanstack/react-router";
import MemoryPage from "@/pages/memory";
import { memoryData } from "@/server/data";
import { memorySearch } from "@/lib/search";
import { title } from "@/lib/title";

// A project's Memory tab: the index and notebooks its agents keep (src/memory.ts).
export const Route = createFileRoute("/p/$project_/memory")({
  validateSearch: memorySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ params, deps }) => memoryData({ data: { project: params.project, search: deps } }),
  head: ({ loaderData, params }) => title(loaderData, `Memory · ${params.project}`),
  component: () => <MemoryPage {...Route.useLoaderData()} />,
});
