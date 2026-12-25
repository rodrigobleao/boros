import { oneLine, type StoredEvent } from "@boros/application";
import type { DefectsReport } from "@boros/kernel";
import { heldShown, routeShown } from "./history-routes.ts";
import { findingShown, shortCommitShown } from "./history-words.ts";

type SecondReadingEvent = Extract<
  StoredEvent["body"],
  { type: "SecondReadingAsked" | "SecondReadingPostponed" | "SecondReadingRecorded" | "DefectsReported" }
>;

type Verdict = Extract<SecondReadingEvent, { type: "SecondReadingRecorded" }>["verdict"];

function secondVerdictShown(verdict: Verdict): string {
  switch (verdict.kind) {
    case "no_defect_found":
      return "second reading found no defect";
    case "defects_found":
      return `second reading found defects: ${verdict.findings.map(findingShown).join("; ")}`;
    case "no_verdict":
      return `second reading ended without a verdict: ${oneLine(verdict.why)}`;
    case "no_other_route":
      return "no second reading: every route of the policy had reviewed the change";
  }
}

export function defectsReportShown(report: DefectsReport): string {
  switch (report.kind) {
    case "issue":
      return `defects told in the issue ${report.place.address}`;
    case "request":
      return `defects to be mended by the stream ${report.stream}, which boros asked for itself`;
    case "nowhere":
      return "defects told only here: boros opened no request to mend them, and the project has no `issues`";
    case "failed":
      return `defects told only here, since telling them elsewhere failed: ${oneLine(report.why)}`;
  }
}

export function saidOfSecondReading(event: SecondReadingEvent): string {
  switch (event.type) {
    case "SecondReadingAsked":
      return `second reading asked of the change at ${shortCommitShown(event.head)}, tier ${event.tier}, by ${routeShown(event.route)}`;
    case "SecondReadingPostponed":
      return `second reading postponed, ${heldShown(event)} until ${new Date(event.until).toISOString()}: ${oneLine(event.why)}`;
    case "SecondReadingRecorded":
      return secondVerdictShown(event.verdict);
    case "DefectsReported":
      return defectsReportShown(event.report);
  }
}
