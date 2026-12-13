import { toast } from "sonner";

/** A refusal from the server: the reason, and where to raise the limit when the server's extension gives a link. */
export type Refused = { error: string; upgrade?: string | null };

/** Shows a refusal as a toast, with an Upgrade button when there's a link for it. */
export function refusedToast(r: Refused) {
  const upgrade = r.upgrade;
  toast.error(r.error, upgrade ? { action: { label: "Upgrade", onClick: () => window.location.assign(upgrade) }, duration: 10_000 } : undefined);
}
