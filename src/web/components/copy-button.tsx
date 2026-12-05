import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export async function copyText(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(message);
    return true;
  } catch {
    toast.error("Couldn't copy. Select the text and copy it yourself.");
    return false;
  }
}

export function CopyButton({
  text,
  message = "Copied",
  label = "Copy",
  iconOnly,
  variant = "outline",
  className,
}: {
  text: string;
  message?: string;
  label?: string;
  iconOnly?: boolean;
  variant?: "outline" | "default" | "ghost" | "secondary";
  className?: string;
}) {
  const [done, setDone] = useState(false);
  const Icon = done ? CheckIcon : CopyIcon;
  return (
    <Button
      type="button"
      variant={variant}
      size={iconOnly ? "icon-lg" : "lg"}
      aria-label={iconOnly ? label : undefined}
      className={className}
      onClick={async () => {
        if (await copyText(text, message)) {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }
      }}
    >
      <Icon />
      {!iconOnly && label}
    </Button>
  );
}
