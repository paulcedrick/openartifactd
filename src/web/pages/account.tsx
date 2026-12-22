import { Link } from "@tanstack/react-router";
import { TerminalIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Shell } from "@/types";
import type { AccountPage } from "../context";
import { AuthFrame, Field, FormError, Or, ProviderButtons, type LoginProps } from "./login";

export type AccountProps = { shell: Shell; account: AccountPage | null; providers: LoginProps["providers"]; devLogin: boolean };

/** First-run setup, accepting an invite, and setting a new password from a reset link. Plain forms: they work before any script loads. */
export default function Account({ shell, account, providers, devLogin }: AccountProps) {
  if (!account) {
    return (
      <AuthFrame shell={shell}>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Nothing to set up here</h1>
        <Link to="/login" className={cn(buttonVariants({ size: "lg" }), "h-11")}>
          Go to sign-in
        </Link>
      </AuthFrame>
    );
  }
  if (account.page === "setup") return <Setup shell={shell} account={account} providers={providers} devLogin={devLogin} />;
  if (account.page === "forgot") return <Forgot shell={shell} account={account} />;
  if (account.page === "signup") return <SignUp shell={shell} account={account} providers={providers} />;
  if (account.page === "finish-signup") return <FinishSignUp shell={shell} account={account} />;
  if (account.page === "code") return <EnterCode shell={shell} account={account} />;
  return <FromLink shell={shell} account={account} />;
}

/** "Check your email": the same answer whether or not the address has an account. */
function Sent({ shell, title, email, children }: { shell: Shell; title: string; email?: string; children: React.ReactNode }) {
  return (
    <AuthFrame shell={shell}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">{title}</h1>
        <p className="mt-1.5 text-muted-foreground">
          {email ? <>We sent a link to <span className="font-medium text-foreground">{email}</span>. </> : null}
          {children}
        </p>
      </div>
      <Link to="/login" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11")}>
        Back to sign-in
      </Link>
    </AuthFrame>
  );
}

/** Typing in an emailed sign-in code. Reached after asking for one, or from the email's link with the code filled in. */
function EnterCode({ shell, account }: { shell: Shell; account: Extract<AccountPage, { page: "code" }> }) {
  return (
    <AuthFrame shell={shell}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">{account.sent ? "Check your email" : "Enter your sign-in code"}</h1>
        <p className="mt-1.5 text-muted-foreground">
          {account.sent ? (
            <>
              If <span className="font-medium text-foreground">{account.email}</span> can sign in here, a six-digit code is on its way. It works for 10 minutes.
            </>
          ) : (
            <>
              For <span className="font-medium text-foreground">{account.email}</span>.
            </>
          )}
        </p>
      </div>
      <FormError error={account.error} />
      <form method="post" action="/auth/code/verify" className="flex flex-col gap-3">
        <input type="hidden" name="email" value={account.email} />
        <input type="hidden" name="next" value={account.next} />
        <Field label="Code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} defaultValue={account.code} required autoFocus className="h-12 text-center font-mono text-2xl tracking-[0.4em]" />
        <Button type="submit" size="lg" className="mt-1 h-11 text-[15px]">
          Sign in
        </Button>
      </form>
      <form method="post" action="/auth/code" className="text-xs text-muted-foreground">
        <input type="hidden" name="email" value={account.email} />
        <input type="hidden" name="next" value={account.next} />
        No email?{" "}
        <button type="submit" className="font-medium text-primary underline-offset-4 hover:underline">
          Send a new code
        </button>{" "}
        or{" "}
        <Link to="/login" className="font-medium text-primary underline-offset-4 hover:underline">
          use another address
        </Link>
        .
      </form>
    </AuthFrame>
  );
}

function Forgot({ shell, account }: { shell: Shell; account: Extract<AccountPage, { page: "forgot" }> }) {
  if (account.sent) {
    return (
      <Sent shell={shell} title="Check your email" email={account.email}>
        If it belongs to an account here, the link sets a new password. It works once, for a day.
      </Sent>
    );
  }
  return (
    <AuthFrame shell={shell}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Forgot your password?</h1>
        <p className="mt-1.5 text-muted-foreground">Enter your email and we'll send a link to set a new one.</p>
      </div>
      <FormError error={account.error} />
      <form method="post" action="/forgot" className="flex flex-col gap-3">
        <Field label="Email" name="email" type="email" defaultValue={account.email} required autoComplete="username" />
        <Button type="submit" size="lg" className="mt-1 h-11 text-[15px]">
          Send reset link
        </Button>
      </form>
    </AuthFrame>
  );
}

function SignUp({ shell, account, providers }: { shell: Shell; account: Extract<AccountPage, { page: "signup" }>; providers: LoginProps["providers"] }) {
  if (account.sent) {
    return (
      <Sent shell={shell} title="Check your email" email={account.email}>
        Open it to choose a password and finish signing up. It works once, for a day.
      </Sent>
    );
  }
  return (
    <AuthFrame shell={shell}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Sign up for {shell.site.name}</h1>
        <p className="mt-1.5 text-muted-foreground">We'll email you a link to choose a password.</p>
      </div>
      <FormError error={account.error} />
      {providers.length > 0 && (
        <>
          <div className="flex flex-col gap-2.5">
            <ProviderButtons providers={providers} q="" />
          </div>
          <Or />
        </>
      )}
      <form method="post" action="/signup" className="flex flex-col gap-3">
        <Field label="Email" name="email" type="email" defaultValue={account.email} required autoComplete="email" />
        <Button type="submit" size="lg" className="mt-1 h-11 text-[15px]">
          Sign up with email
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        Have an account?{" "}
        <Link to="/login" className="font-medium text-primary underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </AuthFrame>
  );
}

function FinishSignUp({ shell, account }: { shell: Shell; account: Extract<AccountPage, { page: "finish-signup" }> }) {
  if (!account.email) {
    return (
      <AuthFrame shell={shell}>
        <div>
          <h1 className="text-xl font-semibold tracking-[-0.01em]">This sign-up link doesn't work</h1>
          <p className="mt-1.5 text-muted-foreground">{account.error ?? "It was already used, it expired, or a newer one replaced it."} Sign up again for a new link.</p>
        </div>
        <a href="/signup" className={cn(buttonVariants({ size: "lg" }), "h-11")}>
          Sign up again
        </a>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame shell={shell}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Finish signing up</h1>
        <p className="mt-1.5 text-muted-foreground">Choose a password for {shell.site.name}.</p>
      </div>
      <FormError error={account.error} />
      <form method="post" action={`/signup/${account.token}`} className="flex flex-col gap-3">
        <Field label="Email" name="email" type="email" value={account.email} readOnly autoComplete="username" className="h-10 bg-muted text-[15px]" />
        <Field label="Your name" name="name" defaultValue={account.name} autoComplete="name" />
        <Field label="Password" name="password" type="password" required minLength={10} autoComplete="new-password" hint="At least 10 characters." />
        <Button type="submit" size="lg" className="mt-1 h-11 text-[15px]">
          Create account
        </Button>
      </form>
    </AuthFrame>
  );
}

function Setup({ shell, account, providers }: { shell: Shell; account: Extract<AccountPage, { page: "setup" }>; providers: LoginProps["providers"]; devLogin: boolean }) {
  return (
    <AuthFrame shell={shell}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Set up {shell.site.name}</h1>
        <p className="mt-1.5 text-muted-foreground">Nobody has an account yet. Create the first one: it's the admin, who can invite everyone else.</p>
      </div>
      <FormError error={account.error} />
      <form method="post" action="/setup" className="flex flex-col gap-3">
        <Field
          label="Setup code"
          name="code"
          defaultValue={account.code}
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="ABCD-EFGH-JKLM"
          className="h-10 font-mono text-[15px] tracking-wider uppercase"
          hint={account.fromSetting ? "The SETUP_CODE this server was deployed with." : "The server printed it to its log when it started."}
        />
        {!account.code && !account.fromSetting && (
          <div className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
            <TerminalIcon className="mt-0.5 size-3.5 shrink-0" />
            <span>
              On the server, run <code className="font-mono text-foreground">docker compose logs app | grep -A2 First-run</code>. The log has a link with the code filled in.
            </span>
          </div>
        )}
        <Field label="Your name" name="name" defaultValue={account.name} autoComplete="name" />
        <Field label="Email" name="email" type="email" defaultValue={account.email} required autoComplete="username" />
        <Field label="Password" name="password" type="password" required minLength={10} autoComplete="new-password" hint="At least 10 characters." />
        <Button type="submit" size="lg" className="mt-1 h-11 text-[15px]">
          Create admin account
        </Button>
      </form>
      {providers.length > 0 && (
        <>
          <Or />
          <div className="flex flex-col gap-2.5">
            <ProviderButtons providers={providers} q="" />
            <p className="text-xs text-muted-foreground">The first person to sign in becomes the admin.</p>
          </div>
        </>
      )}
      <p className="text-xs text-muted-foreground">GitHub and single sign-on are optional. Add them later from the setup check page.</p>
    </AuthFrame>
  );
}

function FromLink({ shell, account }: { shell: Shell; account: Extract<AccountPage, { page: "invite" | "reset" }> }) {
  const invite = account.page === "invite";
  const link = account.link;
  if (!link) {
    return (
      <AuthFrame shell={shell}>
        <div>
          <h1 className="text-xl font-semibold tracking-[-0.01em]">{invite ? "This invite doesn't work" : "This reset link doesn't work"}</h1>
          <p className="mt-1.5 text-muted-foreground">
            {account.error ?? "It was already used, it expired, or it was replaced by a newer one."} Ask an admin of {shell.site.name} for a new link.
          </p>
        </div>
        <Link to="/login" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11")}>
          Go to sign-in
        </Link>
      </AuthFrame>
    );
  }
  if (invite && link.existing) {
    // The email already has an account: joining adds this workspace to it, once its owner is signed in.
    const role = link.role === "admin" ? "an admin" : "a member";
    return (
      <AuthFrame shell={shell}>
        <div>
          <h1 className="text-xl font-semibold tracking-[-0.01em]">{`Join ${link.workspace}`}</h1>
          <p className="mt-1.5 text-muted-foreground">{`You're invited as ${role}, with your account ${link.email}.`}</p>
        </div>
        <FormError error={account.error} />
        {account.you ? (
          <form method="post" action={`/invite/${account.token}`} className="flex flex-col gap-3">
            <Button type="submit" size="lg" className="h-11 text-[15px]">
              {`Join ${link.workspace}`}
            </Button>
          </form>
        ) : (
          <a href={`/login?next=${encodeURIComponent(`/invite/${account.token}`)}`} className={cn(buttonVariants({ size: "lg" }), "h-11 text-[15px]")}>
            {`Sign in as ${link.email}`}
          </a>
        )}
      </AuthFrame>
    );
  }
  return (
    <AuthFrame shell={shell}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">{invite ? `Join ${shell.site.name}` : "Set a new password"}</h1>
        <p className="mt-1.5 text-muted-foreground">
          {invite
            ? `You're invited as ${link.role === "admin" ? "an admin" : "a member"}. Choose a password to finish.`
            : `For ${link.name ?? link.email}. Your other sign-ins end when you save it.`}
        </p>
      </div>
      <FormError error={account.error} />
      <form method="post" action={`/${account.page}/${account.token}`} className="flex flex-col gap-3">
        <Field label="Email" name="email" type="email" value={link.email} readOnly autoComplete="username" className="h-10 bg-muted text-[15px]" />
        {invite && <Field label="Your name" name="name" defaultValue={account.name} autoComplete="name" />}
        <Field label={invite ? "Password" : "New password"} name="password" type="password" required minLength={10} autoComplete="new-password" hint="At least 10 characters." />
        <Button type="submit" size="lg" className="mt-1 h-11 text-[15px]">
          {invite ? "Create account" : "Save password and sign in"}
        </Button>
      </form>
    </AuthFrame>
  );
}
