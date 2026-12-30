import { z } from "zod";
import type { Look } from "./look.ts";
import {
  type FindingOfWeek,
  FindingOfWeekSchema,
  QuietWeekSchema,
  type WeekReading,
  WeekReadSchema,
} from "./week-reading.ts";
import { PageSaysSchema, type ResearchOfWeek } from "./week-research.ts";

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

function showWeek(week: WeekReading, looks: readonly Look[]): WeekShown {
  if (week.kind === "quiet") return week;
  const research = looks.flatMap((look) => look.research ?? []).find(({ until }) => until === week.until);
  return { ...week, findings: week.findings.map((finding) => showFinding(finding, research)) };
}

export function showWeeksOfLooks(looks: readonly Look[], isShown: (look: Look) => boolean): WeekShown[] {
  return looks.filter(isShown).flatMap(({ week }) => (week === undefined ? [] : [showWeek(week, looks)]));
}
