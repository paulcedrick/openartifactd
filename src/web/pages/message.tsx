import { Link } from "@tanstack/react-router";
import { SearchIcon, TriangleAlertIcon } from "lucide-react";
import { AppShell, Logo, useCommandMenu } from "@/components/shell";
import { CommandMenu } from "@/components/command-menu";
import { Button, buttonVariants } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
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
          <div className="relative h-32 w-48" aria-hidden="true">
            <span className="absolute inset-x-6 top-4 h-28 -rotate-6 rounded-2xl bg-card shadow-sm" />
            <span className="absolute inset-x-2 top-0 grid h-28 rotate-3 place-items-center rounded-2xl border-2 border-dashed border-input bg-card font-mono text-4xl font-semibold text-muted-foreground">
              404
            </span>
          </div>
        ) : (
          <span className="grid size-16 place-items-center rounded-2xl bg-destructive/10 text-destructive" aria-hidden="true">
            <TriangleAlertIcon className="size-7" />
          </span>
        )}
        <h1 className="text-3xl font-semibold tracking-[-0.02em]">{title}</h1>
        <p className="max-w-md text-base text-muted-foreground">{message}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {kind === "error" && (
            <Button size="lg" className="h-10 px-4" onClick={() => (onRetry ? onRetry() : location.reload())}>
              Try again
            </Button>
          )}
          <Link to="/" className={cn(buttonVariants({ size: "lg", variant: kind === "error" ? "outline" : "default" }), "h-10 px-4")}>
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
