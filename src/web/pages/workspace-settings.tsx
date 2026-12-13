import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { CheckIcon, TriangleAlertIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Shell } from "@/types";
import { deleteWorkspace, saveWorkspace } from "@/server/data";

export type WorkspaceSettingsProps = { shell: Shell; workspace: { name: string; slug: string }; canEdit: boolean; canDelete: boolean };

/** The workspace's name and address. Its owners and admins change them; everyone else sees them. */
export default function WorkspaceSettings({ shell, workspace, canEdit, canDelete }: WorkspaceSettingsProps) {
  const router = useRouter();
  const save = useServerFn(saveWorkspace);
  const [result, setResult] = useState<{ error?: string; saved?: boolean }>({});
  const [busy, setBusy] = useState(false);
  return (
    <AppShell shell={shell} active="workspace">
      <main className="mx-auto flex max-w-[640px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[40px]">Workspace</h1>
          <p className="mt-2 text-base text-muted-foreground">{canEdit ? "Its name, shown in the switcher, and its address." : "Only the workspace's owners and admins can change these."}</p>
        </div>
        <form
          className="flex flex-col gap-4 rounded-2xl bg-card p-5"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setBusy(true);
            try {
              const r = await save({ data: { name: String(f.get("name") ?? ""), slug: String(f.get("slug") ?? "") } });
              setResult("error" in r ? { error: r.error } : { saved: true });
              await router.invalidate();
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ws-name">Name</Label>
            <Input id="ws-name" name="name" required maxLength={60} defaultValue={workspace.name} disabled={!canEdit} className="h-10 text-base sm:text-sm" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ws-slug">Address</Label>
            <Input id="ws-slug" name="slug" required maxLength={40} defaultValue={workspace.slug} disabled={!canEdit} className="h-10 font-mono text-base sm:text-sm" />
            <p className="text-xs text-muted-foreground">Lowercase letters, digits and dashes. Page links don't use it, so changing it breaks nothing.</p>
          </div>
          {result.error && (
            <Alert variant="destructive" role="alert">
              <TriangleAlertIcon />
              <AlertTitle className="line-clamp-none">{result.error}</AlertTitle>
            </Alert>
          )}
          {result.saved && (
            <p role="status" className="flex items-center gap-1.5 text-sm text-primary">
              <CheckIcon className="size-4" />
              Saved
            </p>
          )}
          {canEdit && (
            <Button type="submit" size="lg" className="h-10 self-start px-4" disabled={busy}>
              Save
            </Button>
          )}
        </form>
        {canDelete && <DeleteWorkspace name={workspace.name} />}
      </main>
    </AppShell>
  );
}

/** Owners only: deletes the workspace and everything in it, once its name is typed. */
function DeleteWorkspace({ name }: { name: string }) {
  const router = useRouter();
  const remove = useServerFn(deleteWorkspace);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      aria-labelledby="ws-delete"
      className="flex flex-col gap-4 rounded-2xl border border-destructive/30 bg-card p-5"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const r = await remove({ data: { name: typed } });
          if ("error" in r) return setError(r.error ?? null);
          await router.navigate({ to: "/" });
          await router.invalidate();
        } finally {
          setBusy(false);
        }
      }}
    >
      <div>
        <h2 id="ws-delete" className="text-lg font-semibold">
          Delete this workspace
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Every page, doc, version and image in it is deleted for good, its agents stop working, and everyone in it loses access. It can't be undone.
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ws-confirm">{`Type ${name} to confirm`}</Label>
        <Input id="ws-confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} className="h-10 text-base sm:text-sm" />
      </div>
      {error && (
        <Alert variant="destructive" role="alert">
          <TriangleAlertIcon />
          <AlertTitle className="line-clamp-none">{error}</AlertTitle>
        </Alert>
      )}
      <Button type="submit" variant="destructive" size="lg" className="h-10 self-start bg-destructive px-4 text-white hover:bg-destructive/90 dark:bg-destructive" disabled={busy || typed.trim() !== name}>
        Delete workspace
      </Button>
    </form>
  );
}
