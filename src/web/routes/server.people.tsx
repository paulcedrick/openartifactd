import { createFileRoute } from "@tanstack/react-router";
import { ServerPeopleScreen } from "@/pages/server";
import { serverPeopleData } from "@/server/data";
import { serverSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/server/people")({
  validateSearch: serverSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => serverPeopleData({ data: deps }),
  head: ({ loaderData }) => title(loaderData, "People · Server"),
  component: () => <ServerPeopleScreen {...Route.useLoaderData()} />,
});
