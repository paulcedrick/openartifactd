import { createFileRoute } from "@tanstack/react-router";
import People from "@/pages/people";
import { peopleData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/settings/people")({
  loader: () => peopleData(),
  head: ({ loaderData }) => title(loaderData, "People"),
  component: () => <People {...Route.useLoaderData()} />,
});
