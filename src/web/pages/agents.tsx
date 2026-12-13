import { Link } from "@tanstack/react-router";
import { PageLink } from "@/components/links";
import { PlusIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { AgentAvatar, PageHead } from "@/components/bits";
import { buttonVariants } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { ago, day, plural, type When } from "@/lib/format";
import type { Shell } from "@/types";

export type AgentInfo = {
  id: number;
  label: string;
  prefix: string;
  created_at: When;
  last_used_at: When | null;
  revoked_at: When | null;
  created_by: string | null;
  /** The app it signed in from (MCP sign-in), when it has no pasted key. */
  signed_in_from: string | null;
  pages: number;
  versions: number;
  projects: string[];
  last_published: When | null;
  latest: { id: string; title: string; project: string | null; created_at: When }[];
};

export type AgentsProps = { shell: Shell; agents: AgentInfo[] };

export default function Agents({ shell, agents }: AgentsProps) {
  const now = shell.now;
  const active = agents.filter((a) => !a.revoked_at);
  const revoked = agents.filter((a) => a.revoked_at);
  return (
    <AppShell shell={shell} active="agents">
      <main className="mx-auto flex max-w-[1200px] flex-col gap-6 px-4 pt-6 pb-14 sm:px-8">
        <PageHead title="Agents" sub="Each agent publishes with its own API key, so you can see and revoke them one at a time.">
          <Link to="/settings/keys" className={buttonVariants()}>
            <PlusIcon />
            Connect an agent
          </Link>
        </PageHead>

        {agents.length === 0 ? (
          <Empty className="rounded-lg border bg-card">
            <EmptyHeader>
              <EmptyTitle>No agents yet</EmptyTitle>
              <EmptyDescription>Create an API key for each agent that publishes here.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Link to="/settings/keys" className={buttonVariants()}>
                Create a key
              </Link>
            </EmptyContent>
          </Empty>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-4">
            {active.map((g) => {
              const recent = g.last_used_at && now - +new Date(g.last_used_at) < 86400_000;
              return (
                <li key={g.id}>
                  <article className="flex h-full flex-col gap-4 rounded-lg border bg-card p-4 shadow-xs">
                    <div className="flex items-start gap-3">
                      <AgentAvatar name={g.label} size={36} ring="" />
                      <div className="min-w-0 flex-1">
                        <h2 className="truncate text-[15px] font-semibold">{g.label}</h2>
                        <span className="text-xs text-muted-foreground">
                          {g.signed_in_from ? (
                            `Signed in from ${g.signed_in_from}`
                          ) : (
                            <>
                              Key <span className="font-mono">{g.prefix}…</span>
                            </>
                          )}
                          {g.created_by && ` · created by ${g.created_by}`}
                        </span>
                      </div>
                      <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
                        <span className={cn("size-2 rounded-full", recent ? "bg-primary" : "bg-input")} aria-hidden="true" />
                        {g.last_used_at ? `used ${ago(g.last_used_at, now)}` : "never used"}
                      </span>
                    </div>
                    <dl className="grid grid-cols-3 divide-x rounded-md border">
                      {(
                        [
                          [g.pages, "pages"],
                          [g.versions, "versions"],
                          [g.projects.length, "projects"],
                        ] as const
                      ).map(([n, l]) => (
                        <div key={l} className="flex flex-col-reverse px-3 py-2">
                          <dt className="text-xs text-muted-foreground">{l}</dt>
                          <dd className="font-mono text-lg font-medium tabular-nums">{n}</dd>
                        </div>
                      ))}
                    </dl>
                    <div className="flex flex-col gap-1">
                      <span className="text-xs font-semibold text-muted-foreground">Latest</span>
                      {g.latest.length === 0 && <span className="py-1 text-muted-foreground">Nothing published yet.</span>}
                      {g.latest.map((l) => (
                        <PageLink key={l.id} id={l.id} className="flex h-8 items-center gap-2.5 border-t first-of-type:border-t-0 hover:text-primary">
                          <span className="min-w-0 flex-1 truncate">{l.title}</span>
                          <span className="text-xs whitespace-nowrap text-muted-foreground">{ago(l.created_at, now)}</span>
                        </PageLink>
                      ))}
                    </div>
                    <div className="mt-auto flex gap-2 border-t pt-3">
                      <Link to="/everything" search={{ agent: [g.label] }} className={cn(buttonVariants({ variant: "outline" }), "flex-1")}>
                        See all pages
                      </Link>
                      <Link to="/settings/keys" hash={`key-${g.id}`} className={cn(buttonVariants({ variant: "ghost" }), "flex-1")}>
                        Manage key
                      </Link>
                    </div>
                  </article>
                </li>
              );
            })}
            {revoked.map((g) => (
              <li key={g.id}>
                <article className="flex h-full flex-col gap-3 rounded-lg border border-dashed border-input p-4">
                  <div className="flex items-center gap-3 opacity-70">
                    <AgentAvatar name={g.label} size={36} ring="" />
                    <div className="min-w-0">
                      <h2 className="truncate text-[15px] font-semibold">{g.label}</h2>
                      <span className="text-xs text-muted-foreground">
                        Key revoked {day(g.revoked_at!)} · {plural(g.pages, "page")} kept
                      </span>
                    </div>
                  </div>
                  <p className="text-muted-foreground">Pages it published stay readable. It can no longer publish.</p>
                </article>
              </li>
            ))}
          </ul>
        )}
      </main>
    </AppShell>
  );
}
