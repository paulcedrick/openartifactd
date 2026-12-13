import { useState } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { PencilIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveTags } from "@/server/data";

const chip = "inline-flex h-7 items-center rounded-full border px-2.5 text-[13px] hover:border-primary";

/** An artifact's tags, each opening its tag's page, and a way to change them (no new version). */
export function EditTags({ id, tags }: { id: string; tags: string[] }) {
  const router = useRouter();
  const save = useServerFn(saveTags);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!editing)
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {tags.map((t) => (
          <Link key={t} to="/t/$tag" params={{ tag: t }} className={chip}>
            #{t}
          </Link>
        ))}
        <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[13px] text-muted-foreground" onClick={() => setEditing(true)}>
          <PencilIcon className="size-3.5" />
          {tags.length ? "Edit tags" : "Add tags"}
        </Button>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const raw = String(new FormData(e.currentTarget).get("tags") ?? "");
          await save({ data: { id, tags: raw.split(/[,#]/) } });
          setEditing(false);
          await router.invalidate();
        } catch (err) {
          toast.error((err as Error).message || "Couldn't save the tags.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <label htmlFor="edit-tags" className="text-[13px] text-muted-foreground">
        Tags, separated by commas
      </label>
      <Input id="edit-tags" name="tags" defaultValue={tags.join(", ")} placeholder="managed-cloud, walkthrough" autoComplete="off" autoFocus className="text-base sm:text-sm" />
      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          Save tags
        </Button>
      </div>
    </form>
  );
}
