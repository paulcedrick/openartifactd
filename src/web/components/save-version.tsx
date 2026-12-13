import { useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { BookmarkPlusIcon, HistoryIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { restoreDocVersion, saveDeckVersion, saveDocVersion } from "@/server/data";
import { refusedToast } from "@/lib/refused";

/**
 * Keeps the live doc as a version now, with a note, instead of waiting for 10 quiet minutes. For a deck: names the
 * version the person's edits went into, and their next edit starts a new one.
 */
export function SaveVersion({ id, className, size = "lg", kind = "doc" }: { id: string; className?: string; size?: "lg" | "sm" | "icon"; kind?: "doc" | "deck" }) {
  const router = useRouter();
  const saveDoc = useServerFn(saveDocVersion);
  const saveDeck = useServerFn(saveDeckVersion);
  const save = async (a: { data: { id: string; note: string } }) => {
    if (kind === "doc") return saveDoc(a);
    const r = await saveDeck(a);
    return r.version ? { version: r.version } : null;
  };
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={<Button variant={size === "lg" ? "outline" : "ghost"} size={size === "icon" ? "icon-sm" : size} aria-label={size === "icon" ? "Save version" : undefined} className={className ?? "h-9"} />}
      >
        <BookmarkPlusIcon />
        {size !== "icon" && "Save version"}
      </DialogTrigger>
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              const r = await save({ data: { id, note: String(new FormData(e.currentTarget).get("note") ?? "") } });
              setOpen(false);
              if (r && "error" in r) refusedToast(r);
              else if (r) {
                toast.success(`Saved v${r.version}`);
                await router.invalidate();
              } else toast("Nothing changed since the last version.");
            } catch (err) {
              toast.error((err as Error).message || "Couldn't save the version.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Save a version</DialogTitle>
            <DialogDescription>
              {kind === "doc"
                ? "Everyone's edits so far become a version you can go back to. Versions are also kept after 10 quiet minutes."
                : "Your edits so far become a version with this note, and your next edit starts a new one. A new one also starts after 10 quiet minutes."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="version-note">What changed</Label>
            <Input id="version-note" name="note" placeholder={kind === "doc" ? "e.g. Added the rollout plan" : "e.g. Fixed the numbers on slide 3"} maxLength={500} autoComplete="off" autoFocus />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              Save version
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Puts an old version back as the live doc (saved as a new version), after asking. */
export function RestoreVersion({ id, version }: { id: string; version: number }) {
  const navigate = useNavigate();
  const restore = useServerFn(restoreDocVersion);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<button type="button" className="inline-flex items-center gap-1 font-medium underline underline-offset-2" />}>
        <HistoryIcon className="size-3.5" />
        Restore this version
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Restore v{version}?</DialogTitle>
          <DialogDescription>
            The live doc goes back to v{version} for everyone who has it open, and that is saved as a new version. Nothing is lost: the versions after v{version} stay in the history.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await restore({ data: { id, version } });
                if ("error" in r) {
                  refusedToast(r);
                  setBusy(false);
                  return;
                }
                toast.success(`Restored v${version} as v${r.version}`);
                await navigate({ to: "/a/$id", params: { id } });
              } catch (err) {
                toast.error((err as Error).message || "Couldn't restore it.");
                setBusy(false);
              }
            }}
          >
            Restore v{version}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
