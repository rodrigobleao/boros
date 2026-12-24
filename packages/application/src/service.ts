import {
  CommitIdSchema,
  HOURS_PER_DAY,
  type Instant,
  InstantSchema,
  KeptTroubleSchema,
  TierSchema,
} from "@boros/kernel";
import { z } from "zod";
import { streamsOf, summaryOver } from "./front.ts";
import type { Application } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { openTroubles } from "./troubles-kept.ts";

const count = z.number().int().nonnegative();

/** What a boros that serves says of itself: the code it runs, since when, what it is doing and within which bounds. */
export const ServiceSchema = z.object({
  version: z.string(),
  /** The commit of the code that runs, when boros runs from a checkout and could read it as it started. */
  commit: CommitIdSchema.optional(),
  /** When this boros began to serve, and the instant of this answer, both by the clock of boros. */
  servingSince: InstantSchema,
  at: InstantSchema,
  /**
   * How many milliseconds before `at` the last pass of the work ended: a number that keeps growing
   * says the work stopped making passes, even while the API answers. Left out until a pass has ended.
   */
  lastPassEndedMsAgo: count.optional(),
  /** How many projects it works on. */
  projects: count,
  /** How many of their streams are under way, neither in the trunk nor parked. */
  underWay: count,
  /** How many reached the trunk in the last hours, and how many hours that is. */
  merged: count,
  mergedOverHours: z.number().positive(),
  /** The bounds of the policy that say how boros works: how many streams at once, and the tier up to which a change enters the trunk by itself. */
  policy: z.object({ maxConcurrentStreams: count, autonomy: TierSchema }),
  /**
   * What keeps going wrong and stops no work, the one told first first, in the words it was told
   * in: each trouble that is open, with what it is about and when it was told first and last.
   */
  troubles: z.array(KeptTroubleSchema),
});
export type Service = z.infer<typeof ServiceSchema>;

/**
 * What only an entry point knows of the boros it is: the version of its code, the commit when it
 * could tell, when it began to serve, and when the last pass of its work ended, read anew for each answer.
 */
export type Running = {
  readonly version: string;
  readonly commit?: string | undefined;
  readonly since: Instant;
  /** When the last pass of the work ended. Nothing before the first one did, or when nobody watches the work. */
  readonly lastPassEndedAt?: Instant | undefined;
};

/** How the work of a project stands: how many streams are under way, and how many reached the trunk lately. */
export type Standing = { readonly underWay: number; readonly merged: number };

/**
 * How many streams of a project are under way, neither merged nor parked, and how many reached the
 * trunk in the last days. The merged ones are counted by the summary itself, so that whatever
 * shows these numbers never disagrees with it.
 */
export async function standingOf(
  app: Pick<Application, "store" | "clock">,
  project: ProjectConfig,
  days: number,
): Promise<Standing> {
  const underWay = (await streamsOf(app, project)).filter(
    ({ state }) => state.status !== "merged" && state.status !== "parked",
  ).length;
  const { merged } = await summaryOver(app, project, days);
  return { underWay, merged: merged.length };
}

/**
 * What this boros is and is doing, over all its projects, with the last days counted back from now,
 * and the troubles that are open.
 */
export async function serviceOf(
  app: Pick<Application, "store" | "clock" | "policy" | "projects">,
  running: Running,
  days: number,
): Promise<Service> {
  const projects = app.projects.all();
  let underWay = 0;
  let merged = 0;
  for (const project of projects) {
    const standing = await standingOf(app, project, days);
    underWay += standing.underWay;
    merged += standing.merged;
  }
  const at = app.clock.now();
  const ended = running.lastPassEndedAt;
  return ServiceSchema.parse({
    version: running.version,
    commit: running.commit,
    servingSince: running.since,
    at,
    // Left out, not made up, until a pass has ended; and a clock set back does not make one end after the answer.
    ...(ended === undefined ? {} : { lastPassEndedMsAgo: Math.max(0, at - ended) }),
    projects: projects.length,
    underWay,
    merged,
    mergedOverHours: days * HOURS_PER_DAY,
    policy: { maxConcurrentStreams: app.policy.maxConcurrentStreams, autonomy: app.policy.risk.autonomy },
    troubles: await openTroubles(app),
  });
}
