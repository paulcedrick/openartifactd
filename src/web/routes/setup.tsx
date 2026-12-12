import { createFileRoute } from "@tanstack/react-router";
import Account from "@/pages/account";
import { accountData } from "@/server/data";
import { title } from "@/lib/title";

// Reached through the Hono route GET /setup, which checks that the server still needs its first account.
export const Route = createFileRoute("/setup")({
  loader: () => accountData(),
  head: ({ loaderData }) => title(loaderData, "Set up"),
  component: () => <Account {...Route.useLoaderData()} />,
});
