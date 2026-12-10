import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { BookmarkPlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveDocVersion } from "@/server/data";

/** Keeps the live doc as a version now, with a note, instead of waiting for 10 quiet minutes. */
export function SaveVersion({ id, className }: { id: string; className?: string }) {
  const router = useRouter();
  const save = useServerFn(saveDocVersion);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="lg" className={className ?? "h-9"} />}>
        <BookmarkPlusIcon />
        Save version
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
              if (r) {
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
            <DialogDescription>Everyone's edits so far become a version you can go back to. Versions are also kept after 10 quiet minutes.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="version-note">What changed</Label>
            <Input id="version-note" name="note" placeholder="e.g. Added the rollout plan" maxLength={500} autoComplete="off" autoFocus />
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
