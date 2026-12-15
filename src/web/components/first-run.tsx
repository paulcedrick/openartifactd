import { Link } from "@tanstack/react-router";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CopyButton } from "./copy-button";
import { PageThumb } from "./bits";

/** The home screen before anything is published: three steps to the first page. */
export function FirstRun({ appUrl }: { appUrl: string }) {
  const cmd = `claude mcp add --transport http artifacts ${appUrl}/mcp --scope user`;
  return (
    <main className="mx-auto grid max-w-[1080px] items-center gap-12 px-4 pt-10 pb-16 sm:px-8 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">Nothing published yet</h1>
          <p className="mt-1.5 max-w-xl text-muted-foreground">Connect an agent and its pages show up here, sorted into projects. It takes about a minute.</p>
        </div>
        <ol className="flex flex-col gap-3">
          <Step n={1} title="Add the server to Claude Code">
            <span className="text-muted-foreground">Run this once. No key needed.</span>
            <span className="mt-1 flex items-start gap-2">
              <code className="block min-w-0 flex-1 rounded-md border bg-well px-3 py-2 font-mono text-[13px] break-all">{cmd}</code>
              <CopyButton text={cmd} message="Command copied" label="Copy command" iconOnly />
            </span>
          </Step>
          <Step n={2} title="Sign in">
            <span className="text-muted-foreground">
              In Claude Code, type <code className="font-mono text-[13px] text-foreground">/mcp</code>, pick artifacts and choose Authenticate, then press Allow in the browser. Using
              claude.ai, Antigravity, Codex, OpenCode or an API key? The API keys page has those setups.
            </span>
            <Link to="/settings/keys" className={cn(buttonVariants({ variant: "outline" }), "mt-2 self-start")}>
              API keys page
            </Link>
          </Step>
          <Step n={3} title="Ask it to publish a page">
            <span className="text-muted-foreground">“Publish this plan as an artifact in the infra project.”</span>
          </Step>
        </ol>
      </div>
      <div className="relative hidden h-[300px] lg:block" aria-hidden="true">
        <PageThumb id="infra" title="Postgres cutover runbook" version={4} className="absolute inset-x-0 top-0 h-[190px] overflow-hidden rounded-lg border" />
        <PageThumb id="metrics" kind="deck" title="Q1 business review" version={2} className="absolute top-[110px] left-10 h-[180px] w-[300px] overflow-hidden rounded-lg border shadow-md" />
      </div>
    </main>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-4 rounded-lg border bg-card p-4">
      <span className="grid size-6 shrink-0 place-items-center rounded-[5px] bg-primary font-mono text-[13px] font-medium text-primary-foreground">{n}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <b className="font-semibold">{title}</b>
        {children}
      </span>
    </li>
  );
}
