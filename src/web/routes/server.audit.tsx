import { createFileRoute } from "@tanstack/react-router";
import { ServerAuditScreen } from "@/pages/server";
import { serverAuditData } from "@/server/data";
import { serverSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/server/audit")({
  validateSearch: serverSearch,
  loaderDeps: ({ search }) => ({ offset: search.offset }),
  loader: ({ deps }) => serverAuditData({ data: deps }),
  head: ({ loaderData }) => title(loaderData, "Audit log · Server"),
  component: () => <ServerAuditScreen {...Route.useLoaderData()} />,
});
