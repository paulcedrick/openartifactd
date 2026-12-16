import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { FileStackIcon, FolderOpenIcon, PlugIcon, SearchXIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { NewDocButton } from "./new-doc";
import type { Shell } from "@/types";

/** Nothing in the workspace at all: no page, doc or deck in any project. */
export const nothingPublished = (shell: Shell) => shell.projects.every((p) => p.pages === 0);

/** The one card every listing shows when it has nothing to list: an icon, what happened, and what to do next. */
export function EmptyCard({ icon, title, children, actions, className }: { icon: ReactNode; title: ReactNode; children?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <Empty className={cn("rounded-lg border bg-card py-12", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle className="text-[15px] font-semibold">{title}</EmptyTitle>
        {children && <EmptyDescription>{children}</EmptyDescription>}
      </EmptyHeader>
      {actions && <EmptyContent className="flex-row flex-wrap justify-center">{actions}</EmptyContent>}
    </Empty>
  );
}

/** The workspace has nothing yet: say so, and offer the two ways to start. */
export function NothingPublished() {
  return (
    <EmptyCard
      icon={<FileStackIcon />}
      title="Nothing published yet"
      actions={
        <>
          <Link to="/" className={buttonVariants()}>
            <PlugIcon />
            Connect an agent
          </Link>
          <NewDocButton variant="outline" />
        </>
      }
    >
      Pages your agents publish show up here, sorted into projects. Connect one to get started, or write a doc yourself.
    </EmptyCard>
  );
}

/** A project (or the pages with none) that holds nothing yet. */
export function EmptyProject({ name }: { name: string | null }) {
  return (
    <EmptyCard icon={<FolderOpenIcon />} title={name ? `Nothing in ${name} yet` : "No pages without a project"} actions={<NewDocButton variant="outline" project={name} />}>
      {name ? `Ask an agent to publish into the ${name} project, or start a doc here.` : "Pages published without a project show up here."}
    </EmptyCard>
  );
}

/** Filters or a search left nothing: name the search and offer the way back. */
export function NoMatches({ q, clear }: { q?: string; clear: ReactNode }) {
  return (
    <EmptyCard icon={<SearchXIcon />} title={q ? `Nothing matches “${q}”` : "Nothing matches these filters"} actions={clear}>
      {q ? "Try other words, or clear the search and filters." : "Try fewer filters."}
    </EmptyCard>
  );
}

/** The class a "clear filters" link takes inside NoMatches. */
export const clearClass = cn(buttonVariants({ variant: "outline" }));
