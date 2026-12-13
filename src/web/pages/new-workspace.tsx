import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Shell } from "@/types";
import { createWorkspace } from "@/server/data";

export type NewWorkspaceProps = { shell: Shell; first: boolean };

/** Makes a workspace. Someone who belongs to none yet lands here after signing in. */
export default function NewWorkspace({ shell, first }: NewWorkspaceProps) {
  const router = useRouter();
  const create = useServerFn(createWorkspace);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <AppShell shell={shell} active={null}>
      <main className="mx-auto flex max-w-[640px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[40px]">{first ? "Make your workspace" : "New workspace"}</h1>
          <p className="mt-2 text-base text-muted-foreground">
            {first
              ? "You aren't in a workspace yet. Make one for your team, or ask someone to invite you to theirs."
              : "A workspace has its own pages, agents and people. You're its owner, and you can invite others from People."}
          </p>
        </div>
        <form
          className="flex flex-col gap-4 rounded-2xl bg-card p-5"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              const r = await create({ data: { name: String(new FormData(e.currentTarget).get("name") ?? "") } });
              if ("error" in r) return setError(r.error);
              await router.navigate({ to: "/" });
              await router.invalidate();
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ws-name">Name</Label>
            <Input id="ws-name" name="name" required maxLength={60} placeholder="Design team" autoComplete="off" className="h-10 text-base sm:text-sm" />
          </div>
          {error && (
            <Alert variant="destructive" role="alert">
              <TriangleAlertIcon />
              <AlertTitle className="line-clamp-none">{error}</AlertTitle>
            </Alert>
          )}
          <Button type="submit" size="lg" className="h-10 self-start px-4" disabled={busy}>
            <PlusIcon />
            Create workspace
          </Button>
        </form>
      </main>
    </AppShell>
  );
}
