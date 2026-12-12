import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { LinkIcon, MailPlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { CopyButton } from "@/components/copy-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ago, day, initials, type When } from "@/lib/format";
import type { Shell } from "@/types";
import { cancelInvite, inviteSomeone, makeResetLink } from "@/server/data";

type PersonRow = { id: number; login: string; name: string | null; email: string | null; provider: string; admin: boolean; created_at: When; last_login_at: When };
type InviteRow = { id: number; email: string; role: "admin" | "member"; created_by: string | null; created_at: When; expires_at: When };

export type PeopleProps = { shell: Shell } & ({ admin: false } | { admin: true; localAccounts: boolean; people: PersonRow[]; invites: InviteRow[] });

const HOW: Record<string, string> = { local: "Email and password", github: "GitHub", oidc: "Single sign-on", dev: "Dev sign-in" };

export default function People(props: PeopleProps) {
  const { shell } = props;
  return (
    <AppShell shell={shell} active="people">
      <main className="mx-auto flex max-w-[960px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[40px]">People</h1>
          <p className="mt-2 max-w-2xl text-base text-muted-foreground">Who can sign in to {shell.site.name}. Invite people with a link you send them yourself; nothing is emailed.</p>
        </div>
        {props.admin ? (
          <Admin {...props} />
        ) : (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>Only admins can see and invite people.</AlertTitle>
          </Alert>
        )}
      </main>
    </AppShell>
  );
}

type Made = { link: string; email: string; expires_at: When; kind: "invite" | "reset" };

function Admin({ shell, localAccounts, people, invites }: Extract<PeopleProps, { admin: true }>) {
  const router = useRouter();
  const invite = useServerFn(inviteSomeone);
  const cancel = useServerFn(cancelInvite);
  const reset = useServerFn(makeResetLink);
  // A new link is only in this component's state: it's shown once, like an API key.
  const [made, setMade] = useState<Made | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = shell.now;

  const run = async (call: () => Promise<{ link: Made } | { error: string }>) => {
    setBusy(true);
    try {
      const r = await call();
      if ("error" in r) {
        setError(r.error);
        setMade(null);
      } else {
        setError(null);
        setMade(r.link);
        await router.invalidate();
      }
      return r;
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {localAccounts ? (
        <section className="flex flex-col gap-4 rounded-2xl bg-card p-5" aria-label="Invite">
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              const r = await run(() => invite({ data: { email: String(f.get("email") ?? ""), role: f.get("role") === "admin" ? "admin" : "member" } }));
              if (!("error" in r)) form.reset();
            }}
          >
            <div className="flex min-w-[240px] flex-1 flex-col gap-1.5">
              <Label htmlFor="invite-email">Email</Label>
              <Input id="invite-email" name="email" type="email" placeholder="sam@example.com" required autoComplete="off" className="h-10 text-base sm:text-sm" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="invite-role">Role</Label>
              <select id="invite-role" name="role" defaultValue="member" className="h-10 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30">
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <Button type="submit" size="lg" className="h-10 px-4" disabled={busy}>
              <MailPlusIcon />
              Make invite link
            </Button>
          </form>
          <p className="-mt-1 text-xs text-muted-foreground">Members publish and read pages and connect agents. Admins also invite people, check the setup and install updates.</p>
          {error && (
            <Alert variant="destructive">
              <TriangleAlertIcon />
              <AlertTitle className="line-clamp-none">{error}</AlertTitle>
            </Alert>
          )}
          {made && (
            <Alert role="status" className="border-primary/40 bg-primary/5 dark:bg-primary/10">
              <LinkIcon />
              <AlertTitle>{made.kind === "invite" ? `Invite link for ${made.email}` : `Password reset link for ${made.email}`}</AlertTitle>
              <AlertDescription>
                <span>{`Send it to them yourself. It works once, until ${day(made.expires_at)}, and isn't shown again.`}</span>
                <span className="mt-2 flex w-full flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 rounded-lg bg-card px-3 py-2 font-mono text-[13px] break-all text-foreground ring-1 ring-border">{made.link}</code>
                  <CopyButton text={made.link} message="Link copied" variant="default" />
                </span>
              </AlertDescription>
            </Alert>
          )}
        </section>
      ) : (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Email and password accounts are off (LOCAL_ACCOUNTS=off).</AlertTitle>
          <AlertDescription>People sign in with GitHub or single sign-on, and who can is set in the server's settings.</AlertDescription>
        </Alert>
      )}

      {invites.length > 0 && (
        <section className="overflow-hidden rounded-2xl bg-card" aria-label="Open invites">
          <h2 className="px-5 pt-4 pb-1 text-sm font-semibold">Open invites</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Invited</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead className="pr-5 text-right" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {invites.map((i) => (
                <TableRow key={i.id}>
                  <TableCell className="pl-5 font-medium">{i.email}</TableCell>
                  <TableCell>{i.role === "admin" ? <Badge>Admin</Badge> : <Badge variant="secondary">Member</Badge>}</TableCell>
                  <TableCell className="text-muted-foreground">{`${ago(i.created_at, now)}${i.created_by ? ` by ${i.created_by}` : ""}`}</TableCell>
                  <TableCell className="text-muted-foreground">{day(i.expires_at)}</TableCell>
                  <TableCell className="pr-5 text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={async () => {
                        await cancel({ data: { id: i.id } });
                        if (made?.email === i.email) setMade(null);
                        await router.invalidate();
                      }}
                    >
                      <XIcon />
                      Cancel
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      <section className="overflow-hidden rounded-2xl bg-card" aria-label="People">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Person</TableHead>
              <TableHead>Signs in with</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Last sign-in</TableHead>
              <TableHead className="pr-5 text-right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {people.map((p) => (
              <TableRow key={p.id}>
                <TableCell className="pl-5">
                  <span className="flex items-center gap-3">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold" aria-hidden="true">
                      {initials(p.name ?? p.login)}
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{p.name ?? p.login}</span>
                      <span className="truncate text-xs text-muted-foreground">{p.email ?? p.login}</span>
                    </span>
                  </span>
                </TableCell>
                <TableCell className="text-muted-foreground">{HOW[p.provider] ?? p.provider}</TableCell>
                <TableCell>{p.admin ? <Badge>Admin</Badge> : <Badge variant="secondary">Member</Badge>}</TableCell>
                <TableCell className="text-muted-foreground">{ago(p.last_login_at, now)}</TableCell>
                <TableCell className="pr-5 text-right">
                  {p.provider === "local" && localAccounts && (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(() => reset({ data: { id: p.id } }))}>
                      <LinkIcon />
                      Reset link
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </>
  );
}
