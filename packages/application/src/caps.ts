import {
  capOver,
  type Instant,
  MICRO_USD_PER_USD,
  MS_PER_WEEK,
  type ProjectId,
  type Spend,
  type StreamId,
} from "@boros/kernel";
import type { Application, StoredEvent } from "./ports.ts";

/** A project that spent what it may in seven days: how much, of how much, and until when it waits. */
export type ReachedCap = {
  readonly project: ProjectId;
  readonly spentMicroUsd: number;
  readonly capMicroUsd: number;
  readonly until: Instant;
  /** The streams of the project. None of them starts anything before `until`. */
  readonly streams: readonly StreamId[];
};

/** What the sessions of a stream cost, each at the instant it was recorded. */
function spendsOf(history: readonly StoredEvent[]): Spend[] {
  return history.flatMap(({ meta, body }) =>
    "usage" in body && body.usage ? [{ at: meta.occurredAt, microUsd: body.usage.costMicroUsd }] : [],
  );
}

/**
 * The projects that spent what they may in the last seven days, from the events of every stream.
 * A project with no cap of its own never appears here.
 */
export function capsReached(
  app: Pick<Application, "projects" | "clock">,
  histories: readonly (readonly StoredEvent[])[],
): ReachedCap[] {
  const byProject = new Map<ProjectId, (readonly StoredEvent[])[]>();
  for (const history of histories) {
    const project = history[0]?.meta.project;
    if (project) byProject.set(project, [...(byProject.get(project) ?? []), history]);
  }
  const reached: ReachedCap[] = [];
  for (const [project, ofProject] of byProject) {
    const budget = app.projects.find(project)?.weeklyBudgetUsd;
    if (budget === undefined) continue;
    const capMicroUsd = budget * MICRO_USD_PER_USD;
    const cap = capOver(ofProject.flatMap(spendsOf), capMicroUsd, MS_PER_WEEK, app.clock.now());
    if (!cap.reached) continue;
    const streams = ofProject.flatMap((history) => history[0]?.meta.stream ?? []);
    reached.push({ project, spentMicroUsd: cap.spentMicroUsd, capMicroUsd, until: cap.until, streams });
  }
  return reached;
}
