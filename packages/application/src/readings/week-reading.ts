import { InstantSchema, StreamIdSchema } from "@boros/kernel";
import { z } from "zod";
import { ScheduledCheckSchema } from "../gates/remote-checks.ts";
import { FindingOfReadingSchema } from "./reading.ts";

export const NUMBERS_OF_WEEK = [
  "streams",
  "merged",
  "mergedAtFirstTry",
  "parked",
  "sessions",
  "attempts",
  "refusals",
  "reviews",
  "clashes",
  "personActs",
  "workedMs",
  "waitedMs",
  "costMicroUsd",
  "pastForecast",
] as const;
export type NumberOfWeek = (typeof NUMBERS_OF_WEEK)[number];

export const WAYS_OF_TREND = ["better", "worse"] as const;

const TrendOfWeekSchema = z.object({
  number: z.enum(NUMBERS_OF_WEEK),
  went: z.enum(WAYS_OF_TREND),
  was: z.number(),
  wasUntil: InstantSchema,
  is: z.number(),
});
export type TrendOfWeek = z.infer<typeof TrendOfWeekSchema>;

export const FindingOfWeekSchema = FindingOfReadingSchema.omit({ signals: true }).extend({
  knownFrom: InstantSchema.optional(),
  question: z.string().optional(),
});
export type FindingOfWeek = z.infer<typeof FindingOfWeekSchema>;

const ChecksOfWeekSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("told"), each: z.array(ScheduledCheckSchema) }),
  z.object({ kind: z.literal("not_told"), why: z.string() }),
]);
export type ChecksOfWeek = z.infer<typeof ChecksOfWeekSchema>;

const StreamOpenedSchema = z.object({
  stream: StreamIdSchema,
  timesTheMiddle: z.number(),
  personActs: z.number().int().nonnegative(),
});
export type StreamOpened = z.infer<typeof StreamOpenedSchema>;

const fieldsOfEveryWeek = {
  since: InstantSchema,
  until: InstantSchema,
  checks: ChecksOfWeekSchema.optional(),
};

export const QuietWeekSchema = z.object({ kind: z.literal("quiet"), ...fieldsOfEveryWeek });

export const WeekReadSchema = z.object({
  kind: z.literal("read"),
  ...fieldsOfEveryWeek,
  streams: z.number().int().positive(),
  wentWorst: z.array(StreamOpenedSchema),
  wentWell: z.array(StreamOpenedSchema),
  findings: z.array(FindingOfWeekSchema),
  unexplained: z.array(StreamIdSchema),
  trends: z.array(TrendOfWeekSchema),
});

export const WeekReadingSchema = z.discriminatedUnion("kind", [QuietWeekSchema, WeekReadSchema]);
export type WeekReading = z.infer<typeof WeekReadingSchema>;

export const PageSaysSchema = z.object({ claim: z.string(), quote: z.string(), address: z.string() });

const WordsOfPageKeptSchema = PageSaysSchema.extend({ question: z.string() });
export type WordsOfPageKept = z.infer<typeof WordsOfPageKeptSchema>;

export const ResearchOfWeekSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answered"), until: InstantSchema, pages: z.array(WordsOfPageKeptSchema) }),
  z.object({ kind: z.literal("failed"), until: InstantSchema, why: z.string() }),
]);
export type ResearchOfWeek = z.infer<typeof ResearchOfWeekSchema>;

const ResearchShownSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answered"), pagesSay: z.array(PageSaysSchema) }),
  z.object({ kind: z.literal("failed"), why: z.string() }),
  z.object({ kind: z.literal("not_yet") }),
]);
type ResearchShown = z.infer<typeof ResearchShownSchema>;

const FindingOfWeekShownSchema = FindingOfWeekSchema.extend({ research: ResearchShownSchema.optional() });
type FindingOfWeekShown = z.infer<typeof FindingOfWeekShownSchema>;

export const WeekShownSchema = z.discriminatedUnion("kind", [
  QuietWeekSchema,
  WeekReadSchema.extend({ findings: z.array(FindingOfWeekShownSchema) }),
]);
export type WeekShown = z.infer<typeof WeekShownSchema>;

type LookThatMayHoldWeek = {
  readonly week?: WeekReading | undefined;
  readonly research?: ResearchOfWeek | undefined;
};

function showResearch(research: ResearchOfWeek | undefined, asked: string): ResearchShown {
  switch (research?.kind) {
    case undefined:
      return { kind: "not_yet" };
    case "failed":
      return { kind: "failed", why: research.why };
    case "answered": {
      const ofQuestion = research.pages.filter(({ question }) => question === asked);
      return { kind: "answered", pagesSay: ofQuestion.map(({ question: _asked, ...page }) => page) };
    }
  }
}

function showFinding(finding: FindingOfWeek, research: ResearchOfWeek | undefined): FindingOfWeekShown {
  if (finding.question === undefined) return finding;
  return { ...finding, research: showResearch(research, finding.question) };
}

function showWeek(week: WeekReading, looks: readonly LookThatMayHoldWeek[]): WeekShown {
  if (week.kind === "quiet") return week;
  const research = looks.flatMap((look) => look.research ?? []).find(({ until }) => until === week.until);
  return { ...week, findings: week.findings.map((finding) => showFinding(finding, research)) };
}

export function showWeeksOfLooks<Look extends LookThatMayHoldWeek>(
  looks: readonly Look[],
  isShown: (look: Look) => boolean,
): WeekShown[] {
  return looks.filter(isShown).flatMap(({ week }) => (week === undefined ? [] : [showWeek(week, looks)]));
}
