import { createFileRoute } from "@tanstack/react-router";
import Transfer from "@/pages/transfer";
import { transferData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/settings/transfer")({
  loader: () => transferData(),
  head: ({ loaderData }) => title(loaderData, "Export and import"),
  component: () => <Transfer {...Route.useLoaderData()} />,
});
