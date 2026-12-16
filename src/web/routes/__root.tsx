/// <reference types="vite/client" />
import { useEffect, type ReactNode } from "react";
import { HeadContent, Outlet, Scripts, createRootRoute, useRouter, useRouterState, type ErrorComponentProps } from "@tanstack/react-router";
import Message from "@/pages/message";
import { THEME_SCRIPT } from "@/lib/theme";
import { reportError, reportUncaught } from "@/lib/report-errors";
import { shellData } from "@/server/data";
import css from "../app.css?url";
import appleIcon from "../apple-touch-icon.png?no-inline";

// The logo on its pine tile (docs/brand/icon.svg). Phones get the PNG.
const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%230f2622'/%3E%3Cg transform='translate(16 16) scale(.84) translate(-16.25 -16)'%3E%3Cpath fill-rule='evenodd' fill='%23ffffff' d='M11 8.3a7.7 7.7 0 1 0 0 15.4a7.7 7.7 0 1 0 0-15.4zm0 3.4a4.3 4.3 0 1 1 0 8.6a4.3 4.3 0 1 1 0-8.6z'/%3E%3Crect x='15.3' y='8.3' width='3.4' height='15.4' fill='%23ffffff'/%3E%3Crect x='20.6' y='8.3' width='8.6' height='15.4' fill='%232aa898'/%3E%3C/g%3E%3C/svg%3E";

export const Route = createRootRoute({
  // Who is signed in, for the not-found and error screens. Each page loads its own copy with the rest of its data.
  loader: () => shellData(),
  staleTime: Infinity,
  head: () => ({
    meta: [{ charSet: "utf-8" }, { name: "viewport", content: "width=device-width, initial-scale=1, interactive-widget=resizes-content" }],
    links: [
      { rel: "stylesheet", href: css },
      { rel: "icon", href: FAVICON },
      { rel: "apple-touch-icon", href: appleIcon },
    ],
    // Runs before paint, so a dark page never flashes white.
    scripts: [{ children: THEME_SCRIPT }],
  }),
  shellComponent: Document,
  component: () => (
    <>
      <ReportErrors />
      <PendingBar />
      <Outlet />
    </>
  ),
  notFoundComponent: NotFound,
  errorComponent: Failure,
});

function Document({ children }: { children: ReactNode }) {
  return (
    // The theme script sets the dark class before React loads.
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

/** When the server's extension tracks errors, the screens send theirs to it. */
function ReportErrors() {
  const on = Route.useLoaderData()?.site.reportErrors;
  useEffect(() => {
    if (on) reportUncaught();
  }, [on]);
  return null;
}

/** A thin bar at the top while the next page's data loads (only when it takes a moment). */
function PendingBar() {
  const pending = useRouterState({ select: (s) => s.status === "pending" });
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden">
      <div className={pending ? "h-full w-1/3 animate-[oa-pending_1s_ease-in-out_infinite] bg-primary" : "hidden"} />
    </div>
  );
}

function NotFound() {
  const shell = Route.useLoaderData();
  return <Message shell={shell} kind="not-found" title="There's nothing at this address" message="It may have a typo, or the page moved. Search for it, or go back to your projects." />;
}

function Failure({ error }: ErrorComponentProps) {
  const shell = Route.useLoaderData();
  const router = useRouter();
  if (import.meta.env.DEV) console.error(error);
  useEffect(() => {
    if (shell?.site.reportErrors) reportError(error);
  }, [error, shell?.site.reportErrors]);
  return (
    <Message
      shell={shell ?? { site: { name: "openartifactd", appUrl: "", version: "" }, user: null, update: null, now: Date.now() }}
      kind="error"
      title="Something went wrong"
      message="The error was logged on the server. Try again in a moment; your pages are safe."
      onRetry={() => router.invalidate()}
    />
  );
}
