import { createFileRoute } from "@tanstack/react-router";
import Account from "@/pages/account";
import { accountData } from "@/server/data";
import { title } from "@/lib/title";

// Reached through the Hono route GET /invite/:token, which looks the link up.
export const Route = createFileRoute("/invite/$token")({
  loader: () => accountData(),
  head: ({ loaderData }) => title(loaderData, "Join"),
  component: () => <Account {...Route.useLoaderData()} />,
});
