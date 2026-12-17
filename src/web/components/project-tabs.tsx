import { Link } from "@tanstack/react-router";
import { BrainIcon, FileStackIcon } from "lucide-react";

const tab =
  "-mb-px inline-flex items-center gap-2 border-b-2 border-transparent px-1 pb-2.5 text-sm font-medium text-muted-foreground hover:text-foreground aria-[current=page]:border-foreground aria-[current=page]:text-foreground [&_svg]:size-4";
const count = "rounded-full bg-muted px-1.5 font-mono text-[11px] leading-[18px] tabular-nums text-muted-foreground";

/** A project's two sides: the pages agents published, and the memory they keep. */
export function ProjectTabs({ project, pages, notebooks, active }: { project: string; pages: number; notebooks: number; active: "pages" | "memory" }) {
  return (
    <nav aria-label="Project" className="flex gap-5 border-b">
      <Link to="/p/$project" params={{ project }} activeOptions={{ exact: true, includeSearch: false }} aria-current={active === "pages" ? "page" : undefined} className={tab}>
        <FileStackIcon />
        Pages <span className={count}>{pages}</span>
      </Link>
      <Link to="/p/$project/memory" params={{ project }} activeOptions={{ includeSearch: false }} aria-current={active === "memory" ? "page" : undefined} className={tab}>
        <BrainIcon />
        Memory <span className={count}>{notebooks}</span>
      </Link>
    </nav>
  );
}
