import { displayCardRef, isSingleRepo } from "@boros/shared";
import { useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { useHeart } from "./hooks";

const KEY = "boros.project";

/**
 * The project the screens are about: the one in the address, otherwise the last one used, otherwise the first.
 * There is always one as soon as a project exists.
 */
export function useCurrentProject(): string | undefined {
  const params = useParams({ strict: false }) as { project?: string };
  const heart = useHeart();
  const slugs = heart.data?.projects.map((p) => p.slug) ?? [];
  const stored = localStorage.getItem(KEY);
  useEffect(() => {
    if (params.project) localStorage.setItem(KEY, params.project);
  }, [params.project]);
  return params.project ?? (stored && slugs.includes(stored) ? stored : slugs[0]);
}

/**
 * A card's id as the project shows it (boros#265): `#12` when the project has one repository, `repo#12` otherwise; an
 * old `AREA-N` id as it is.
 */
export function useCardRef(project: string | undefined): (id: string) => string {
  const heart = useHeart();
  const found = heart.data?.projects.find((p) => p.slug === project);
  const single = found ? isSingleRepo(found) : false;
  return (id) => displayCardRef(id, single);
}

/** Whether the project's cards read `#12` (it has one repository). */
export function useSingleRepo(project: string | undefined): boolean {
  const heart = useHeart();
  const found = heart.data?.projects.find((p) => p.slug === project);
  return found ? isSingleRepo(found) : false;
}
