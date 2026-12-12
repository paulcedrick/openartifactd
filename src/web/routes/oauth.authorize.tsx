import { createFileRoute } from "@tanstack/react-router";
import Consent from "@/pages/consent";
import { consentData } from "@/server/data";
import { title } from "@/lib/title";

/** MCP sign-in consent. The Hono app checks the request and passes it in (src/app.tsx, src/oauth.ts). */
export const Route = createFileRoute("/oauth/authorize")({
  loader: () => consentData(),
  head: ({ loaderData }) => title(loaderData, loaderData?.client ? `Allow ${loaderData.client}` : "Connect an app"),
  component: () => <Consent {...Route.useLoaderData()} />,
});
