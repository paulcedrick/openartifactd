import { createFileRoute } from "@tanstack/react-router";
import Account from "@/pages/account";
import { accountData } from "@/server/data";
import { title } from "@/lib/title";

// Reached through the Hono routes for sign-in codes sent by email, only when the server's extension turns them on.
export const Route = createFileRoute("/auth/code_/verify")({
  loader: () => accountData(),
  head: ({ loaderData }) => title(loaderData, "Sign-in code"),
  component: () => <Account {...Route.useLoaderData()} />,
});
