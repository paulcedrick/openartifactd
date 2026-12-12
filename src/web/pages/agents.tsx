import { Link } from "@tanstack/react-router";
import { PageLink } from "@/components/links";
import { PlusIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { AgentAvatar, PageThumb } from "@/components/bits";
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
      <main className="mx-auto flex max-w-[1280px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[40px]">Agents</h1>
            <p className="mt-2 max-w-2xl text-base text-muted-foreground">Each agent publishes with its own API key, so you can see and revoke them one at a time.</p>
          </div>
          <Link to="/settings/keys" className={cn(buttonVariants({ size: "lg" }), "h-9 px-3")}>
            <PlusIcon />
            Connect an agent
          </Link>
        </div>

        {agents.length === 0 ? (
          <Empty className="rounded-2xl bg-card">
            <EmptyHeader>
              <EmptyTitle>No agents yet</EmptyTitle>
              <EmptyDescription>Create an API key for each agent that publishes here.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Link to="/settings/keys" className={cn(buttonVariants(), "h-9 px-3")}>
                Create a key
              </Link>
            </EmptyContent>
          </Empty>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-5">
            {active.map((g) => {
              const recent = g.last_used_at && now - +new Date(g.last_used_at) < 86400_000;
              return (
                <li key={g.id}>
                  <article className="flex h-full flex-col gap-5 rounded-[18px] bg-card p-5">
                    <div className="flex items-start gap-3">
                      <AgentAvatar name={g.label} size={44} ring="" />
                      <div className="min-w-0 flex-1">
                        <h2 className="truncate text-lg font-semibold">{g.label}</h2>
                        <span className="text-[13px] text-muted-foreground">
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
                      <span className="flex items-center gap-1.5 text-[13px] whitespace-nowrap text-muted-foreground">
                        <span className={cn("size-2 rounded-full", recent ? "bg-emerald-500" : "bg-muted-foreground/40")} aria-hidden="true" />
                        {g.last_used_at ? `used ${ago(g.last_used_at, now)}` : "never used"}
                      </span>
                    </div>
                    <dl className="grid grid-cols-3 gap-2">
                      {(
                        [
                          [g.pages, "pages"],
                          [g.versions, "versions"],
                          [g.projects.length, "projects"],
                        ] as const
                      ).map(([n, l]) => (
                        <div key={l} className="rounded-xl bg-muted/60 px-3 py-2.5">
                          <dd className="text-2xl font-semibold tabular-nums">{n}</dd>
                          <dt className="text-[13px] text-muted-foreground">{l}</dt>
                        </div>
                      ))}
                    </dl>
                    <div className="flex flex-col gap-1">
                      <span className="text-[13px] font-medium text-muted-foreground">Latest</span>
                      {g.latest.length === 0 && <span className="py-1 text-muted-foreground">Nothing published yet.</span>}
                      {g.latest.map((l) => (
                        <PageLink key={l.id} id={l.id} className="flex items-center gap-2.5 rounded-lg py-1.5 hover:text-primary">
                          <PageThumb id={l.id} compact className="h-7 w-10 shrink-0 rounded-[5px] p-1!" />
                          <span className="min-w-0 flex-1 truncate font-medium">{l.title}</span>
                          <span className="text-[13px] whitespace-nowrap text-muted-foreground">{ago(l.created_at, now)}</span>
                        </PageLink>
                      ))}
                    </div>
                    <div className="mt-auto flex gap-2 border-t pt-4">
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
                <article className="flex h-full flex-col gap-3 rounded-[18px] border-2 border-dashed border-input p-5">
                  <div className="flex items-center gap-3 opacity-70">
                    <AgentAvatar name={g.label} size={44} ring="" className="grayscale" />
                    <div className="min-w-0">
                      <h2 className="truncate text-lg font-semibold">{g.label}</h2>
                      <span className="text-[13px] text-muted-foreground">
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
