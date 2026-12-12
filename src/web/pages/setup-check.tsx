import { useCallback, useEffect, useState } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { CircleCheckIcon, CircleDashedIcon, CircleMinusIcon, CircleXIcon, InfoIcon, LoaderCircleIcon, PartyPopperIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { CopyButton } from "@/components/copy-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Shell } from "@/types";
import type { Check, CheckStatus, SetupReport } from "../../setup-check.ts";

export type SetupCheckProps = { shell: Shell; welcome?: boolean } & ({ admin: false } | { admin: true; report: SetupReport });

export default function SetupCheck(props: SetupCheckProps) {
  const { shell } = props;
  return (
    <AppShell shell={shell} active="setup">
      <main className="mx-auto flex max-w-[960px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[40px]">Setup check</h1>
          <p className="mt-2 max-w-2xl text-base text-muted-foreground">Each part of this server, tested now, with what to change when something is wrong.</p>
        </div>
        {props.admin ? (
          <Report report={props.report} welcome={props.welcome} />
        ) : (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>Only admins can see the setup check.</AlertTitle>
          </Alert>
        )}
      </main>
    </AppShell>
  );
}

/** The two checks that depend on the path from this browser to the server. */
function useBrowserChecks(b: SetupReport["browser"]): [Check[], () => void] {
  const pending = (id: string, title: string): Check => ({ id, title, status: "info", summary: "Checking…" });
  const [checks, setChecks] = useState<Check[]>([pending("browser-address", "Address in the browser"), pending("pages", "Page domain"), pending("live", "Live editing")]);

  const run = useCallback(() => {
    const set = (c: Check) => setChecks((all) => all.map((x) => (x.id === c.id ? c : x)));
    setChecks([pending("browser-address", "Address in the browser"), pending("pages", "Page domain"), pending("live", "Live editing")]);

    // Sign-in callbacks and cookies use APP_URL, so the site must be opened at exactly that address.
    const here = location.origin;
    set(
      here === b.appUrl
        ? { id: "browser-address", title: "Address in the browser", status: "ok", summary: `You opened this page at ${here}, which matches APP_URL.` }
        : {
            id: "browser-address",
            title: "Address in the browser",
            status: "fail",
            summary: `You opened this page at ${here}, but APP_URL is ${b.appUrl}. Sign-in sends people to APP_URL, and the page domain only lets APP_URL frame pages.`,
            fix: `Set APP_URL=${here} if that is the right address, or open ${b.appUrl}.`,
          },
    );

    const host = new URL(b.probeUrl).host;
    fetch(b.probeUrl, { cache: "no-store", signal: AbortSignal.timeout(8000) })
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as { app?: string; host?: string } | null;
        if (!r.ok || body?.app !== "openartifactd") throw new Error(`it answered ${r.status} but not as this app. The proxy may send that domain somewhere else.`);
        set({ id: "pages", title: "Page domain", status: "ok", summary: `Pages load from ${host}: its DNS, certificate and proxy reach this app.` });
      })
      .catch((e: Error) =>
        set({
          id: "pages",
          title: "Page domain",
          status: "fail",
          summary: `Your browser couldn't reach ${b.probeUrl}: ${e.name === "TimeoutError" ? "no answer in 8 seconds" : e.message}. Published pages won't show.`,
          fix: "Check that the page domain (a wildcard DNS name in the default setup) points at this server, has a valid certificate, and that the proxy passes it to the app with its Host header.",
        }),
      );

    let settled = false;
    const done = (c: Check) => {
      if (settled) return;
      settled = true;
      set(c);
    };
    try {
      const ws = new WebSocket(b.socketUrl);
      const timer = setTimeout(() => {
        ws.close();
        done({ id: "live", title: "Live editing", status: "fail", summary: "The socket didn't open in 8 seconds.", fix: "The proxy must pass WebSocket upgrades on /collab/ to the app." });
      }, 8000);
      ws.onmessage = (m) => {
        clearTimeout(timer);
        done(m.data === "ok" ? { id: "live", title: "Live editing", status: "ok", summary: "WebSockets get through, so people can edit docs together." } : { id: "live", title: "Live editing", status: "warn", summary: "The socket opened but answered something unexpected." });
      };
      ws.onerror = () => {
        clearTimeout(timer);
        done({ id: "live", title: "Live editing", status: "fail", summary: "The socket was refused, so docs can't be edited together live.", fix: "The proxy must pass WebSocket upgrades (Upgrade and Connection headers) on /collab/ to the app." });
      };
    } catch (e) {
      done({ id: "live", title: "Live editing", status: "fail", summary: `Couldn't open a socket: ${(e as Error).message}` });
    }
  }, [b.appUrl, b.probeUrl, b.socketUrl]);

  useEffect(run, [run]);
  return [checks, run];
}

function Report({ report, welcome }: { report: SetupReport; welcome?: boolean }) {
  const router = useRouter();
  const [browser, rerunBrowser] = useBrowserChecks(report.browser);
  const [busy, setBusy] = useState(false);
  const groups = [{ title: "From your browser", checks: browser }, ...report.groups];
  const all = groups.flatMap((g) => g.checks);
  const failing = all.filter((c) => c.status === "fail").length;
  const warning = all.filter((c) => c.status === "warn").length;
  const checking = browser.some((c) => c.summary === "Checking…");

  return (
    <>
      {welcome && (
        <Alert role="status" className="border-primary/40 bg-primary/5 dark:bg-primary/10">
          <PartyPopperIcon />
          <AlertTitle>You're the admin.</AlertTitle>
          <AlertDescription>
            <span>
              Below is how this server is set up. Invite your team from the{" "}
              <Link to="/settings/people" className="font-medium text-primary underline-offset-4 hover:underline">
                People
              </Link>{" "}
              page, then connect an agent from{" "}
              <Link to="/" className="font-medium text-primary underline-offset-4 hover:underline">
                the home page
              </Link>
              .
            </span>
          </AlertDescription>
        </Alert>
      )}
      <section className="flex flex-wrap items-center gap-4 rounded-2xl bg-card p-5" aria-live="polite">
        <span className={cn("grid size-11 place-items-center rounded-full", failing ? "bg-destructive/10 text-destructive" : warning ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-primary/10 text-primary")}>
          {checking ? <LoaderCircleIcon className="size-5 animate-spin" /> : failing ? <CircleXIcon className="size-5" /> : warning ? <TriangleAlertIcon className="size-5" /> : <CircleCheckIcon className="size-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{checking ? "Checking…" : failing ? `${failing} thing${failing === 1 ? "" : "s"} to fix` : warning ? `Works, with ${warning} thing${warning === 1 ? "" : "s"} to look at` : "Everything checked works"}</p>
          <p className="text-sm text-muted-foreground">Settings are environment variables in the server's .env file; restart the app after changing them.</p>
        </div>
        <Button
          variant="outline"
          size="lg"
          className="h-10"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await router.invalidate();
              rerunBrowser();
            } finally {
              setBusy(false);
            }
          }}
        >
          <RefreshCwIcon className={cn(busy && "animate-spin")} />
          Check again
        </Button>
      </section>
      {groups.map((g) => (
        <section key={g.title} className="flex flex-col gap-2" aria-label={g.title}>
          <h2 className="px-1 text-sm font-semibold text-muted-foreground">{g.title}</h2>
          <ul className="flex flex-col overflow-hidden rounded-2xl bg-card">
            {g.checks.map((c) => (
              <CheckRow key={c.id} check={c} />
            ))}
          </ul>
        </section>
      ))}
      <p className="text-sm text-muted-foreground">
        Every setting is described in{" "}
        <a className="text-primary underline-offset-4 hover:underline" href="https://github.com/paulcedrick/openartifactd/blob/main/docs/configuration.md">
          docs/configuration.md
        </a>
        .
      </p>
    </>
  );
}

const ICON: Record<CheckStatus, { icon: typeof CircleCheckIcon; className: string; label: string }> = {
  ok: { icon: CircleCheckIcon, className: "text-primary", label: "Works" },
  warn: { icon: TriangleAlertIcon, className: "text-amber-600 dark:text-amber-400", label: "Look at this" },
  fail: { icon: CircleXIcon, className: "text-destructive", label: "Broken" },
  off: { icon: CircleMinusIcon, className: "text-muted-foreground", label: "Not set up" },
  info: { icon: InfoIcon, className: "text-muted-foreground", label: "Note" },
};

function CheckRow({ check }: { check: Check }) {
  const pending = check.summary === "Checking…";
  const s = ICON[check.status];
  const Icon = pending ? CircleDashedIcon : s.icon;
  return (
    <li className="flex gap-3 border-b border-border/60 px-5 py-4 last:border-b-0" data-status={check.status}>
      <Icon className={cn("mt-0.5 size-5 shrink-0", pending ? "animate-pulse text-muted-foreground" : s.className)} aria-label={pending ? "Checking" : s.label} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p>
          <b className="font-semibold">{check.title}</b>
          <span className="text-muted-foreground">{` · ${check.summary}`}</span>
        </p>
        {check.fix && check.status !== "ok" && <p className="text-sm">{check.fix}</p>}
        {check.facts && check.facts.length > 0 && (
          <dl className="mt-0.5 grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-sm">
            {check.facts.map((f) => (
              <div key={f.label} className="contents">
                <dt className="text-muted-foreground">{f.label}</dt>
                <dd className="flex min-w-0 items-center gap-1.5">
                  <code className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[12.5px]">{f.value}</code>
                  {f.copy && <CopyButton text={f.value} message="Copied" label={`Copy ${f.label}`} iconOnly variant="ghost" className="size-7" />}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </li>
  );
}

