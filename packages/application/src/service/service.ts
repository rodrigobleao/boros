import {
  CommitIdSchema,
  HOURS_PER_DAY,
  type Instant,
  InstantSchema,
  isOver,
  TierSchema,
} from "@boros/kernel";
import { z } from "zod";
import { listTroublesToShow, OpenTroubleSchema } from "../log/open-troubles.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { streamsOf, summaryOver } from "./front.ts";
import type { StreamReading } from "./streams-read.ts";

const count = z.number().int().nonnegative();

const TroubleOfServiceSchema = OpenTroubleSchema.unwrap().pick({ about: true, words: true, since: true });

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
  underWay: count,
  /** How many reached the trunk in the last hours, and how many hours that is. */
  merged: count,
  mergedOverHours: z.number().positive(),
  /** The bounds of the policy that say how boros works: how many streams at work on this machine at once, and the tier up to which a change enters the trunk by itself. */
  policy: z.object({ maxConcurrentStreams: count, autonomy: TierSchema }),
  troubles: z
    .array(TroubleOfServiceSchema)
    .describe(
      "What goes wrong and stops no work, the oldest first: each for as long as it lasts, and one with no end to wait for, such as a notice that was given up or a request that this API failed to serve, for a day at the most. `about` names the thing, `since` is when it was first told, or when it last happened for one that is over as soon as it is told, and `words` are the ones it was told in, on one line. They may quote what a program or a server said, so a client takes out what commands a terminal before it prints them in one. The list is empty when nothing goes wrong.",
    ),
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

function isStreamUnderWay({ state }: StreamReading): boolean {
  return !isOver(state) || state.status === "inconsistent";
}

export async function standingOf(
  app: Pick<Application, "store" | "clock" | "policy">,
  project: ProjectConfig,
  days: number,
): Promise<Standing> {
  const underWay = (await streamsOf(app, project)).filter(isStreamUnderWay).length;
  const { merged } = await summaryOver(app, project, days);
  return { underWay, merged: merged.length };
}

/** What this boros is and is doing, over all its projects, with the last days counted back from now. */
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
  const troubles = await listTroublesToShow(app);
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
    troubles,
  });
}
