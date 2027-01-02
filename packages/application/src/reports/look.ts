import {
  addUsage,
  EffectIdSchema,
  InstantSchema,
  NO_USAGE,
  OrganizationIdSchema,
  ProjectIdSchema,
  type RunUsage,
  RunUsageSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import type { RunEnding } from "../agent/run-contract.ts";
import { type Reading, ReadingSchema } from "../readings/reading.ts";
import {
  ResearchOfWeekSchema,
  showWeeksOfLooks,
  type WeekReading,
  WeekReadingSchema,
  type WeekShown,
} from "../readings/week-reading.ts";
import type { InterviewRunEntry } from "../requests/interview-home.ts";
import { IssuesReadingSchema } from "./issue-answer.ts";

const EndingOfLookSchema = z.enum(["answered", "failed", "postponed"]);

/**
 * How a run of a look ended, by the kind of its ending. Every kind that a runtime may answer is
 * here, so a look is recorded however its run ended.
 */
const ENDING_OF_LOOK: Readonly<Record<RunEnding["kind"], z.infer<typeof EndingOfLookSchema>>> = {
  answered: "answered",
  failed: "failed",
  postponed: "postponed",
  invalid_request: "failed",
};

export function endingOfLook({ kind }: RunEnding): z.infer<typeof EndingOfLookSchema> {
  return ENDING_OF_LOOK[kind];
}

/**
 * One run of a look at a project, as the store keeps it apart from the streams: a look is no
 * stream, and what it consumed would otherwise be counted nowhere. A round that took two runs is
 * two looks, and a look that opened nothing is recorded too.
 */
export const LookSchema = z
  .object({
    /** The name of the run, which names it again after a crash: a run is recorded once under it. */
    run: EffectIdSchema,
    organization: OrganizationIdSchema,
    project: ProjectIdSchema,
    recordedAt: InstantSchema,
    usage: RunUsageSchema,
    ending: EndingOfLookSchema,
    /** The streams that the look opened, none when it opened nothing. */
    opened: z.array(StreamIdSchema).readonly(),
    reading: ReadingSchema.optional(),
    issues: IssuesReadingSchema.optional().catch(undefined),
    week: WeekReadingSchema.optional().catch(undefined),
    research: ResearchOfWeekSchema.optional().catch(undefined),
  })
  .readonly();
export type Look = z.infer<typeof LookSchema>;

/** The looks of a period, counted: what a report and a summary say of them. */
export const LooksCountSchema = z.object({
  /** How many runs of a look there were. */
  runs: z.number().int().nonnegative(),
  /** Of them, the ones that asked for work: they opened a stream at least. */
  askedForWork: z.number().int().nonnegative(),
  /** What they consumed, together. */
  usage: RunUsageSchema,
});
export type LooksCount = z.infer<typeof LooksCountSchema>;

/** The count of no look, as a period without one has. */
export const NO_LOOKS: LooksCount = { runs: 0, askedForWork: 0, usage: NO_USAGE };

export const NO_RECORDED_LOOKS: readonly Look[] = [];

export function listReadingsOfLooks(looks: readonly Look[]): Reading[] {
  return looks.flatMap(({ reading }) => reading ?? []);
}

export function listWeekReadingsOfLooks(looks: readonly Look[]): WeekReading[] {
  return looks.flatMap(({ week }) => week ?? []);
}

export function showReadingsOfLooks(
  looks: readonly Look[],
  isShown: (look: Look) => boolean,
): { readonly weeklyReadings: WeekShown[]; readonly readings: Reading[] } {
  return {
    weeklyReadings: showWeeksOfLooks(looks, isShown),
    readings: listReadingsOfLooks(looks.filter(isShown)),
  };
}

function hasAskedAnAgent({ reading, issues, week }: Look): boolean {
  if (issues?.kind === "asked" || issues?.kind === "unchanged" || issues?.kind === "closed") return false;
  return reading?.kind !== "quiet" && week?.kind !== "quiet";
}

/** The looks counted, of the ones that `inPeriod` takes. */
export function looksCounted(looks: readonly Look[], inPeriod: (look: Look) => boolean): LooksCount {
  const taken = looks.filter(inPeriod).filter(hasAskedAnAgent);
  return {
    runs: taken.length,
    askedForWork: taken.filter((look) => look.opened.length > 0).length,
    usage: taken.reduce((total, look) => addUsage(total, look.usage), NO_USAGE),
  };
}

export const NO_RUNS_OF_INTERVIEWS: readonly InterviewRunEntry[] = [];

export function sumSessionsOfNoStream(
  looks: LooksCount,
  runsOfInterviews: readonly InterviewRunEntry[],
  isKeptInPeriod: (run: InterviewRunEntry) => boolean,
): { readonly usage: RunUsage; readonly sessions: number } {
  const counted = runsOfInterviews.filter(isKeptInPeriod);
  return {
    usage: counted.reduce((total, run) => addUsage(total, run.usage), looks.usage),
    sessions: looks.runs + counted.length,
  };
}
