import { createFileRoute } from "@tanstack/react-router";
import Home from "@/pages/home";
import { homeData } from "@/server/data";
import { homeSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/")({
  validateSearch: homeSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => homeData({ data: deps }),
  head: ({ loaderData }) => title(loaderData, "Projects"),
  component: () => <Home {...Route.useLoaderData()} />,
});
