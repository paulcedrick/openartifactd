import { TriangleAlertIcon } from "lucide-react";
import { AppShell, Logo } from "@/components/shell";
import { PageThumb } from "@/components/bits";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { Shell } from "@/types";

export type LoginProps = {
  shell: Shell;
  error?: string;
  next: string;
  providers: { id: "github" | "oidc"; label: string }[];
  access?: string;
  devLogin: boolean;
  /** Shows the email and password form. */
  password: boolean;
  /** Nobody has an account yet: offer the first-run setup too. */
  setup: boolean;
  /** With a mailer: "Forgot your password?" leads to a form that emails a reset link. */
  forgot?: boolean;
  /** Sign-up is open (the server's extension): a link to it. */
  signUp?: boolean;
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

/** The card on the wall of page thumbnails: sign-in, first-run setup, invites and resets. */
export function AuthFrame({ shell, children }: { shell: Shell; children: React.ReactNode }) {
  return (
    <AppShell shell={shell} active={null} bare>
      <div className="relative grid min-h-svh place-items-center overflow-hidden px-4 py-10">
        <div className="pointer-events-none absolute inset-0 grid grid-cols-3 gap-5 p-6 opacity-50 sm:grid-cols-4 dark:opacity-25" aria-hidden="true">
          {WALL.map((w, i) => (
            <PageThumb key={w} id={w} className={cn("h-44 rounded-2xl", i % 2 ? "rotate-2" : "-rotate-2")} />
          ))}
        </div>
        <main className="relative flex w-full max-w-[420px] flex-col gap-5 rounded-[20px] bg-card p-8 shadow-xl ring-1 ring-foreground/5">
          <Logo className="size-10 rounded-xl" />
          {children}
          {(shell.site.terms || shell.site.privacy) && (
            <p className="flex gap-4 text-xs text-muted-foreground">
              {shell.site.terms && (
                <a href={shell.site.terms} className="underline-offset-4 hover:underline">
                  Terms
                </a>
              )}
              {shell.site.privacy && (
                <a href={shell.site.privacy} className="underline-offset-4 hover:underline">
                  Privacy
                </a>
              )}
            </p>
          )}
        </main>
      </div>
    </AppShell>
  );
}

export function FormError({ error }: { error?: string | null }) {
  if (!error) return null;
  return (
    <Alert variant="destructive" role="alert">
      <TriangleAlertIcon />
      <AlertTitle className="line-clamp-none">{error}</AlertTitle>
    </Alert>
  );
}

/** A labelled input for the account forms. */
export function Field({ label, hint, ...input }: { label: string; hint?: string } & React.ComponentProps<"input">) {
  const id = `f-${input.name}`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} className="h-10 text-[15px]" {...input} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** "or", between ways to sign in. */
export const Or = () => (
  <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
    <span className="h-px flex-1 bg-border" />
    or
    <span className="h-px flex-1 bg-border" />
  </div>
);

export function ProviderButtons({ providers, q }: { providers: LoginProps["providers"]; q: string }) {
  return providers.map((p) => (
    <a key={p.id} href={`/auth/${p.id}${q}`} className={cn(buttonVariants({ variant: p.id === "github" ? "default" : "outline", size: "lg" }), "h-11 text-[15px]", p.id === "github" && "bg-stone-900 text-white hover:bg-stone-800 dark:bg-white dark:text-stone-900 dark:hover:bg-stone-200")}>
      {p.id === "github" ? GITHUB : KEY}
      {p.label}
    </a>
  ));
}

export default function Login({ shell, error, next, providers, access, devLogin, password, setup, forgot, signUp }: LoginProps) {
  const q = next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <AuthFrame shell={shell}>
      <div>
        <h1 className="text-2xl font-semibold tracking-[-0.01em]">Sign in to {shell.site.name}</h1>
        <p className="mt-1.5 text-muted-foreground">{access ? `Pages your agents publish. ${access}` : "Pages your agents publish, in one place."}</p>
      </div>
      <FormError error={error} />
      <div className="flex flex-col gap-2.5">
        <ProviderButtons providers={providers} q={q} />
        {password && (
          <>
            {providers.length > 0 && <Or />}
            <form method="post" action="/auth/password" className="flex flex-col gap-3">
              <input type="hidden" name="next" value={next} />
              <Field label="Email" name="email" type="email" autoComplete="username" required />
              <Field label="Password" name="password" type="password" autoComplete="current-password" required />
              <Button type="submit" size="lg" className="mt-1 h-11 text-[15px]">
                Sign in
              </Button>
              {forgot ? (
                <a href="/forgot" className="text-xs font-medium text-primary underline-offset-4 hover:underline">
                  Forgot your password?
                </a>
              ) : (
                <p className="text-xs text-muted-foreground">Forgot your password? Ask an admin for a reset link.</p>
              )}
            </form>
          </>
        )}
        {setup && (
          <p className="text-sm text-muted-foreground">
            New server? The first person to sign in becomes the admin, or{" "}
            <a href="/setup" className="font-medium text-primary underline-offset-4 hover:underline">
              set it up with an email and password
            </a>
            .
          </p>
        )}
        {signUp && (
          <p className="text-sm text-muted-foreground">
            New here?{" "}
            <a href="/signup" className="font-medium text-primary underline-offset-4 hover:underline">
              Create an account
            </a>
          </p>
        )}
        {devLogin && (
          <form method="post" action={`/auth/dev${q}`}>
            <Button type="submit" variant="outline" size="lg" className="h-11 w-full text-[15px]">
              Dev sign-in (local only)
            </Button>
          </form>
        )}
      </div>
    </AuthFrame>
  );
}
