import { createFileRoute } from "@tanstack/react-router";
import Everything from "@/pages/everything";
import { everythingData } from "@/server/data";
import { everythingSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/everything")({
  validateSearch: everythingSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => everythingData({ data: deps }),
  head: ({ loaderData }) => title(loaderData, loaderData?.filter.q ? `“${loaderData.filter.q}”` : "Everything"),
  component: () => <Everything {...Route.useLoaderData()} />,
});
