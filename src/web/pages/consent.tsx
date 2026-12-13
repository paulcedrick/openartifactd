import { TriangleAlertIcon } from "lucide-react";
import { AppShell, Logo } from "@/components/shell";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Shell } from "@/types";

export type ConsentProps = {
  shell: Shell;
  error: string | null;
  client: string | null;
  redirectHost: string | null;
  agent: string;
  workspaces?: { id: number; name: string }[];
  fields: Record<string, string>;
};

/**
 * MCP sign-in: an app such as Claude Code asks to act as an agent. A plain form post, so it works with
 * scripts off and the server decides everything.
 */
export default function Consent({ shell, error, client, redirectHost, agent, workspaces, fields }: ConsentProps) {
  const local = !!redirectHost && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(redirectHost);
  return (
    <AppShell shell={shell} active={null} bare>
      <div className="grid min-h-svh place-items-center bg-well px-4 py-10">
        <main className="flex w-full max-w-[420px] flex-col gap-5 rounded-lg border bg-card p-7 shadow-sm">
          <Logo className="size-8 rounded-md bg-primary text-primary-foreground" />
          {!client ? (
            <>
              <h1 className="text-xl font-semibold tracking-[-0.01em]">Couldn't connect the app</h1>
              <Alert variant="destructive" role="alert">
                <TriangleAlertIcon />
                <AlertTitle className="line-clamp-none">{error ?? "Start the sign-in again from your app."}</AlertTitle>
              </Alert>
            </>
          ) : (
            <>
              <div>
                <h1 className="text-xl font-semibold tracking-[-0.01em]">
                  Allow {client} to use {shell.site.name}?
                </h1>
                <p className="mt-1.5 text-muted-foreground">
                  It will be able to publish, read and edit pages and docs as an agent. You can revoke it any time on the API keys page.
                </p>
              </div>
              {error && (
                <Alert variant="destructive" role="alert">
                  <TriangleAlertIcon />
                  <AlertTitle className="line-clamp-none">{error}</AlertTitle>
                </Alert>
              )}
              <form method="post" action="/oauth/authorize" className="flex flex-col gap-5">
                {Object.entries(fields).map(([k, v]) => (
                  <input key={k} type="hidden" name={k} value={v} />
                ))}
                {workspaces && (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="workspace">Workspace</Label>
                    <select id="workspace" name="workspace" defaultValue={workspaces[0]!.id} className="h-10 rounded-lg border border-input bg-transparent px-2.5 text-[15px] dark:bg-input/30">
                      {workspaces.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                    <p className="text-sm text-muted-foreground">The agent works only in this workspace: its pages, docs and agents.</p>
                  </div>
                )}
                <div className="flex flex-col gap-2">
                  <Label htmlFor="agent">Agent name</Label>
                  <Input id="agent" name="agent" defaultValue={agent} required maxLength={60} autoComplete="off" spellCheck={false} className="h-10 font-mono text-[15px]" />
                  <p className="text-sm text-muted-foreground">Pages it publishes show this name. Use the same name on another machine to sign in as the same agent.</p>
                </div>
                <div className="flex gap-2.5">
                  <Button type="submit" name="decision" value="allow" size="lg" className="h-11 flex-1 text-[15px]">
                    Allow
                  </Button>
                  <Button type="submit" name="decision" value="deny" variant="outline" size="lg" className="h-11 flex-1 text-[15px]" formNoValidate>
                    Cancel
                  </Button>
                </div>
              </form>
              <p className="border-t pt-4 text-sm text-muted-foreground">
                Signed in as <span className="font-medium text-foreground">{shell.user?.login}</span>. After this you'll go back to{" "}
                <span className="font-mono text-foreground">{redirectHost}</span>
                {local ? ", the app on this computer." : ". Only allow apps you started yourself."}
              </p>
            </>
          )}
        </main>
      </div>
    </AppShell>
  );
}
