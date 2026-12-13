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
import { saveWorkspace } from "@/server/data";

export type WorkspaceSettingsProps = { shell: Shell; workspace: { name: string; slug: string }; canEdit: boolean };

/** The workspace's name and address. Its owners and admins change them; everyone else sees them. */
export default function WorkspaceSettings({ shell, workspace, canEdit }: WorkspaceSettingsProps) {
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
      </main>
    </AppShell>
  );
}
