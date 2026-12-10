import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { FilePlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { createDoc } from "@/server/data";

/** Makes an empty doc (in a project, when given) and opens it, ready to type in. */
export function NewDocButton({ project, className, variant = "outline" }: { project?: string | null; className?: string; variant?: "outline" | "default" }) {
  const make = useServerFn(createDoc);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant={variant}
      size="lg"
      className={className ?? "h-10 px-4"}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const r = await make({ data: { project: project ?? null } });
          await navigate({ to: "/a/$id", params: { id: r.id } });
        } catch (e) {
          toast.error((e as Error).message || "Couldn't make the doc.");
          setBusy(false);
        }
      }}
    >
      <FilePlusIcon />
      New doc
    </Button>
  );
}
