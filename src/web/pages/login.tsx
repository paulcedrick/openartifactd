import { TriangleAlertIcon } from "lucide-react";
import { AppShell, Logo } from "@/components/shell";
import { PageThumb } from "@/components/bits";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Shell } from "@/types";

export type LoginProps = {
  shell: Shell;
  error?: string;
  next: string;
  providers: { id: "github" | "oidc"; label: string }[];
  access?: string;
  devLogin: boolean;
};

const GITHUB = (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="size-[18px]">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
  </svg>
);

const KEY = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="size-[18px]">
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l9-9M17 6l3 3M15 8l2 2" />
  </svg>
);

const WALL = ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8", "w9", "w10", "w11", "w12"];

export default function Login({ shell, error, next, providers, access, devLogin }: LoginProps) {
  const q = next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <AppShell shell={shell} active={null} bare>
      <div className="relative grid min-h-svh place-items-center overflow-hidden px-4 py-10">
        <div className="pointer-events-none absolute inset-0 grid grid-cols-3 gap-5 p-6 opacity-50 sm:grid-cols-4 dark:opacity-25" aria-hidden="true">
          {WALL.map((w, i) => (
            <PageThumb key={w} id={w} className={cn("h-44 rounded-2xl", i % 2 ? "rotate-2" : "-rotate-2")} />
          ))}
        </div>
        <main className="relative flex w-full max-w-[400px] flex-col gap-5 rounded-[20px] bg-card p-8 shadow-xl ring-1 ring-foreground/5">
          <Logo className="size-10 rounded-xl" />
          <div>
            <h1 className="text-2xl font-semibold tracking-[-0.01em]">Sign in to {shell.site.name}</h1>
            <p className="mt-1.5 text-muted-foreground">{access ? `Pages your agents publish. ${access}` : "Pages your agents publish, in one place."}</p>
          </div>
          {error && (
            <Alert variant="destructive" role="alert">
              <TriangleAlertIcon />
              <AlertTitle className="line-clamp-none">{error}</AlertTitle>
            </Alert>
          )}
          <div className="flex flex-col gap-2.5">
            {providers.map((p) => (
              <a key={p.id} href={`/auth/${p.id}${q}`} className={cn(buttonVariants({ variant: p.id === "github" ? "default" : "outline", size: "lg" }), "h-11 text-[15px]", p.id === "github" && "bg-stone-900 text-white hover:bg-stone-800 dark:bg-white dark:text-stone-900 dark:hover:bg-stone-200")}>
                {p.id === "github" ? GITHUB : KEY}
                {p.label}
              </a>
            ))}
            {devLogin && (
              <form method="post" action={`/auth/dev${q}`}>
                <Button type="submit" variant="outline" size="lg" className="h-11 w-full text-[15px]">
                  Dev sign-in (local only)
                </Button>
              </form>
            )}
          </div>
        </main>
      </div>
    </AppShell>
  );
}
