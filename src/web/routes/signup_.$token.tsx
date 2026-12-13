import { createFileRoute } from "@tanstack/react-router";
import Account from "@/pages/account";
import { accountData } from "@/server/data";
import { title } from "@/lib/title";

// Reached through the Hono route GET /signup/:token, which looks the emailed link up.
export const Route = createFileRoute("/signup_/$token")({
  loader: () => accountData(),
  head: ({ loaderData }) => title(loaderData, "Finish signing up"),
  component: () => <Account {...Route.useLoaderData()} />,
});
