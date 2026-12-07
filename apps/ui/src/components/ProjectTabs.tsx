import type { ProjectInfo } from "@boros/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import clsx from "clsx";
import { useEffect, useRef } from "react";
import { useHeart, usePinnedProjects } from "../lib/hooks";
import { orderProjects, PROJECT_DOT, revealTab } from "../lib/projectTabs";

function Tab({ project, current }: { project: ProjectInfo; current: boolean }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const dot = PROJECT_DOT[project.status];
  useEffect(() => {
    if (current && ref.current) revealTab(ref.current);
  }, [current]);
  return (
    <Link
      ref={ref}
      to="/p/$project"
      params={{ project: project.slug }}
      aria-current={current ? "page" : undefined}
      onFocus={(e) => revealTab(e.currentTarget)}
      className={clsx(
        "relative flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm transition-colors hover:bg-highlight hover:text-hover",
        current && "bg-selected font-semibold",
      )}
    >
      <span aria-hidden title={dot.label} className={clsx("h-2 w-2 rounded-full", dot.className)} />
      {project.name}
      <span className="sr-only">, {dot.label}</span>
    </Link>
  );
}

/** The header's project switcher: tabs from 600 px up, a compact picker below that. */
export function ProjectSwitcher({ current }: { current: string | undefined }) {
  const heart = useHeart();
  const navigate = useNavigate();
  const { pinned, toggle } = usePinnedProjects();
  const projects = orderProjects(heart.data?.projects ?? [], pinned);
  const isPinned = current !== undefined && pinned.includes(current);
  return (
    <>
      <label className="flex min-w-24 flex-1 items-center gap-2 min-[600px]:hidden">
        <span className="sr-only">Project</span>
        <select
          value={current ?? ""}
          onChange={(e) => void navigate({ to: "/p/$project", params: { project: e.target.value } })}
          className="w-full min-w-0 max-w-[14rem] truncate rounded-lg border border-border bg-input px-3 py-1.5 text-base font-semibold"
        >
          {projects.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {/* A row of its own until there is room beside the header's buttons. */}
      <div className="hidden min-w-0 items-center gap-1 min-[600px]:flex min-[600px]:max-lg:order-last min-[600px]:max-lg:basis-full lg:flex-1">
        <nav aria-label="Projects" className="flex min-w-0 gap-1 overflow-x-auto p-1">
          {projects.map((p) => (
            <Tab key={p.slug} project={p} current={p.slug === current} />
          ))}
        </nav>
        {current && (
          <button
            type="button"
            onClick={() => toggle(current)}
            className="shrink-0 rounded-lg px-2 py-1 text-xs text-muted transition-colors hover:bg-highlight hover:text-hover"
            title={isPinned ? "Stop keeping this project first" : "Keep this project first"}
          >
            {isPinned ? "Unpin" : "Pin"}
          </button>
        )}
      </div>
    </>
  );
}
