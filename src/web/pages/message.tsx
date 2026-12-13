import { Link } from "@tanstack/react-router";
import { SearchIcon, TriangleAlertIcon } from "lucide-react";
import { AppShell, Logo, useCommandMenu } from "@/components/shell";
import { CommandMenu } from "@/components/command-menu";
import { Button, buttonVariants } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import type { Shell } from "@/types";

export type MessageProps = { shell: Shell; kind: "not-found" | "error"; title: string; message: string; onRetry?: () => void };

/** Not found and server errors. A signed-out visitor gets no top bar. */
export default function Message({ shell, kind, title, message, onRetry }: MessageProps) {
  const [open, setOpen] = useCommandMenu();
  return (
    <AppShell shell={shell} active={null} bare={!shell.user}>
      {!shell.user && (
        <header className="flex items-center gap-2.5 px-4 py-3.5 font-semibold sm:px-8">
          <Logo />
          {shell.site.name}
        </header>
      )}
      <main className="mx-auto flex max-w-[640px] flex-col items-center gap-5 px-4 pt-16 pb-20 text-center">
        {kind === "not-found" ? (
          <span className="rounded-md border bg-card px-3 py-1 font-mono text-sm font-medium text-muted-foreground" aria-hidden="true">
            404
          </span>
        ) : (
          <span className="grid size-10 place-items-center rounded-md bg-destructive/10 text-destructive" aria-hidden="true">
            <TriangleAlertIcon className="size-5" />
          </span>
        )}
        <h1 className="text-[22px] font-semibold tracking-[-0.01em]">{title}</h1>
        <p className="max-w-md text-muted-foreground">{message}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {kind === "error" && (
            <Button onClick={() => (onRetry ? onRetry() : location.reload())}>
              Try again
            </Button>
          )}
          <Link to="/" className={buttonVariants({ variant: kind === "error" ? "outline" : "default" })}>
            Back to projects
          </Link>
          {kind === "not-found" && shell.user && (
            <Button variant="outline" size="lg" className="h-10 px-4" onClick={() => setOpen(true)}>
              <SearchIcon />
              Search <Kbd>⌘K</Kbd>
            </Button>
          )}
        </div>
      </main>
      {shell.user && <CommandMenu open={open} onOpenChange={setOpen} />}
    </AppShell>
  );
}
