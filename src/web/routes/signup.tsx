import { createFileRoute } from "@tanstack/react-router";
import Account from "@/pages/account";
import { accountData } from "@/server/data";
import { title } from "@/lib/title";

// Reached through the Hono route GET /signup, only when the server's extension opens sign-up.
export const Route = createFileRoute("/signup")({
  loader: () => accountData(),
  head: ({ loaderData }) => title(loaderData, "Sign up"),
  component: () => <Account {...Route.useLoaderData()} />,
});
