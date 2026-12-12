import { Link } from "@tanstack/react-router";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CopyButton } from "./copy-button";
import { ProjectArt } from "./bits";

/** The home screen before anything is published: three steps to the first page. */
export function FirstRun({ appUrl }: { appUrl: string }) {
  const cmd = `claude mcp add --transport http artifacts ${appUrl}/mcp --scope user --header "Authorization: Bearer oa_your_key"`;
  return (
    <main className="mx-auto grid max-w-[1120px] items-center gap-12 px-4 pt-12 pb-16 sm:px-8 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[40px]">Nothing published yet</h1>
          <p className="mt-3 max-w-xl text-base text-muted-foreground">Connect an agent and its pages show up here, sorted into projects. It takes about a minute.</p>
        </div>
        <ol className="flex flex-col gap-3">
          <Step n={1} title="Create a key for your agent">
            <span className="text-muted-foreground">One key per agent, so every page shows who published it.</span>
            <Link to="/settings/keys" className={cn(buttonVariants(), "mt-2 h-9 self-start px-3")}>
              Create a key
            </Link>
          </Step>
          <Step n={2} title="Connect it over MCP">
            <span className="text-muted-foreground">
              In Claude Code, run this with your key in place of <code className="font-mono text-[13px] text-foreground">oa_your_key</code>. The keys page has the setup for other
              clients and for keeping the key in an environment variable.
            </span>
            <span className="mt-1 flex items-start gap-2">
              <code className="block min-w-0 flex-1 rounded-lg bg-muted px-3 py-2 font-mono text-[13px] break-all">{cmd}</code>
              <CopyButton text={cmd} message="Command copied" label="Copy command" iconOnly />
            </span>
          </Step>
          <Step n={3} title="Ask it to publish a page">
            <span className="text-muted-foreground">“Publish this plan as an artifact in the infra project.”</span>
          </Step>
        </ol>
      </div>
      <div className="relative hidden h-[340px] lg:block" aria-hidden="true">
        <ProjectArt name="infra" className="absolute inset-0 h-[300px] rounded-[24px] opacity-90" />
        <ProjectArt name="metrics" className="absolute top-20 left-16 h-[260px] w-[300px] rounded-[24px] shadow-lg" />
      </div>
    </main>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-4 rounded-2xl bg-card p-4">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary font-semibold text-primary-foreground">{n}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <b className="font-semibold">{title}</b>
        {children}
      </span>
    </li>
  );
}
