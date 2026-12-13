import { displayCardRef, isSingleRepo } from "@boros/shared";
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useContext, useEffect } from "react";
import { api } from "./api";
import { type HeartState, useHeart } from "./hooks";

/** Stands in when there is no QueryClient; it never fetches. */
const FALLBACK = new QueryClient();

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

/** Whether the project's cards read `#12` (it has one repository). */
export function useSingleRepo(project: string | undefined): boolean {
  // Without a QueryClient (a component rendered on its own) the project's repositories are unknown: `repo#12`.
  const client = useContext(QueryClientContext);
  const heart = useQuery(
    {
      queryKey: ["state"],
      queryFn: () => api<HeartState>("GET", "/api/state"),
      refetchInterval: 30_000,
      enabled: client !== undefined,
    },
    client ?? FALLBACK,
  );
  const found = heart.data?.projects.find((p) => p.slug === project);
  return found ? isSingleRepo(found) : false;
}

/** A card's id as the project shows it: `#12` when the project has one repository, `repo#12` otherwise. */
export function useCardRef(project: string | undefined): (id: string) => string {
  const single = useSingleRepo(project);
  return (id) => displayCardRef(id, single);
}
