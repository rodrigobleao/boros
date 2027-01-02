import type { Instant } from "@boros/kernel";
import type { FindingOfReading, Reading } from "../readings/reading.ts";
import type { Days } from "../readings/signal.ts";
import { countWithNoun, keepFirstTextsThatFit, writeInstantAsDate } from "../shared/text.ts";

export const MAX_FINDINGS_OF_DAYS_CHARS = 20_000;

const NOTHING_FOUND = "The daily readings of the week found nothing.";

const FOUND =
  "What the daily readings of the week found, as the owner was shown it, the newest first, each with the end of the reading that told it. Do not tell one of these again unless it came back after that:";

export type FindingOfDays = { readonly toldAt: Instant; readonly finding: FindingOfReading };

export function listFindingsOfDays(readings: readonly Reading[], { since, until }: Days): FindingOfDays[] {
  return readings
    .filter((reading) => reading.until > since && reading.since < until)
    .flatMap((reading) =>
      reading.kind === "read" ? reading.findings.map((finding) => ({ toldAt: reading.until, finding })) : [],
    )
    .sort((one, other) => other.toldAt - one.toldAt);
}

function writeFindingAsShown({ toldAt, finding }: FindingOfDays): string {
  const { signals: _counted, ...shown } = finding;
  return JSON.stringify({ toldAt: writeInstantAsDate(toldAt), ...shown });
}

export function describeFindingsOfDays(found: readonly FindingOfDays[]): string {
  if (found.length === 0) return NOTHING_FOUND;
  const lines = found.map(writeFindingAsShown);
  const fitting = keepFirstTextsThatFit(lines, "\n", MAX_FINDINGS_OF_DAYS_CHARS);
  const leftOut = lines.length - fitting.length;
  const older = `${countWithNoun(leftOut, "older finding")} left out, for these to fit.`;
  return [FOUND, ...fitting, ...(leftOut === 0 ? [] : [older])].join("\n");
}
