import { useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { PencilIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { renameTag } from "@/server/data";
import { plural } from "@/lib/format";

/** Renames a tag on every artifact; a name that is already a tag merges the two. Then opens the tag's new page. */
export function RenameTag({ tag, className }: { tag: string; className?: string }) {
  const navigate = useNavigate();
  const rename = useServerFn(renameTag);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" className={className ?? "h-10"} />}>
        <PencilIcon />
        Rename
      </DialogTrigger>
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              const r = await rename({ data: { from: tag, to: String(new FormData(e.currentTarget).get("name") ?? "") } });
              if ("error" in r) {
                toast.error(r.error);
                return;
              }
              setOpen(false);
              toast.success(`#${tag} is now #${r.tag} on ${plural(r.artifacts, "artifact")}`);
              await navigate({ to: "/t/$tag", params: { tag: r.tag } });
            } catch (err) {
              toast.error((err as Error).message || "Couldn't rename the tag.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename #{tag}</DialogTitle>
            <DialogDescription>Every artifact tagged #{tag} gets the new name. If that tag already exists, the two become one.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="tag-name">New name</Label>
            <Input id="tag-name" name="name" defaultValue={tag} maxLength={100} autoComplete="off" autoFocus required />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              Rename tag
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Merge": moves the artifacts of a similar tag onto this one, after asking. */
export function MergeTag({ from, into, count }: { from: string; into: string; count: number }) {
  const router = useRouter();
  const rename = useServerFn(renameTag);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<button type="button" className="text-[13px] font-medium text-primary hover:underline" />}>Merge here</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Merge #{from} into #{into}?
          </DialogTitle>
          <DialogDescription>
            The {plural(count, "artifact")} tagged #{from} get #{into} instead, and #{from} goes away. Nothing else about them changes.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await rename({ data: { from, to: into } });
                if ("error" in r) toast.error(r.error);
                else {
                  setOpen(false);
                  toast.success(`Merged #${from} into #${into}`);
                  await router.invalidate();
                }
              } catch (err) {
                toast.error((err as Error).message || "Couldn't merge the tags.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Merge
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
