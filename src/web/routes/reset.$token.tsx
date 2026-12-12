import { createFileRoute } from "@tanstack/react-router";
import Account from "@/pages/account";
import { accountData } from "@/server/data";
import { title } from "@/lib/title";

// Reached through the Hono route GET /reset/:token, which looks the link up.
export const Route = createFileRoute("/reset/$token")({
  loader: () => accountData(),
  head: ({ loaderData }) => title(loaderData, "New password"),
  component: () => <Account {...Route.useLoaderData()} />,
});
