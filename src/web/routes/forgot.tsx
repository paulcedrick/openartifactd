import { createFileRoute } from "@tanstack/react-router";
import Account from "@/pages/account";
import { accountData } from "@/server/data";
import { title } from "@/lib/title";

// Reached through the Hono route GET /forgot, only when the server can email reset links.
export const Route = createFileRoute("/forgot")({
  loader: () => accountData(),
  head: ({ loaderData }) => title(loaderData, "Forgot password"),
  component: () => <Account {...Route.useLoaderData()} />,
});
