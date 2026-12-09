/// <reference types="vite/client" />
import type { ReactNode } from "react";
import { HeadContent, Outlet, Scripts, createRootRoute, useRouter, useRouterState, type ErrorComponentProps } from "@tanstack/react-router";
import Message from "@/pages/message";
import { THEME_SCRIPT } from "@/lib/theme";
import { shellData } from "@/server/data";
import css from "../app.css?url";

const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230f766e'/%3E%3Cpath d='M10 24V8h7a5 5 0 010 10h-7' stroke='white' stroke-width='3.2' fill='none'/%3E%3C/svg%3E";

export const Route = createRootRoute({
  // Who is signed in, for the not-found and error screens. Each page loads its own copy with the rest of its data.
  loader: () => shellData(),
  staleTime: Infinity,
  head: () => ({
    meta: [{ charSet: "utf-8" }, { name: "viewport", content: "width=device-width, initial-scale=1, interactive-widget=resizes-content" }],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..600&display=swap" },
      { rel: "stylesheet", href: css },
      { rel: "icon", href: FAVICON },
    ],
    // Runs before paint, so a dark page never flashes white.
    scripts: [{ children: THEME_SCRIPT }],
  }),
  shellComponent: Document,
  component: () => (
    <>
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
