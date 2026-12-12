import { createFileRoute } from "@tanstack/react-router";
import SetupCheck from "@/pages/setup-check";
import { setupCheckData } from "@/server/data";
import { title } from "@/lib/title";

export const Route = createFileRoute("/settings/setup")({
  validateSearch: (r: Record<string, unknown>): { welcome?: boolean } => (r.welcome === 1 || r.welcome === "1" || r.welcome === true ? { welcome: true } : {}),
  loader: () => setupCheckData(),
  head: ({ loaderData }) => title(loaderData, "Setup check"),
  component: function SetupCheckRoute() {
    const { welcome } = Route.useSearch();
    return <SetupCheck {...Route.useLoaderData()} welcome={welcome} />;
  },
});
