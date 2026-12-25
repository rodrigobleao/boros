import { ID_MAX_CHARS, StreamIdSchema } from "../shared/ids.ts";
import type {
  DefectsTaken,
  DiagnosisOutcome,
  GateOutcome,
  PlanningOutcome,
  ReviewOutcome,
  RunOutcome,
  SecondReadingOutcome,
  StreamCommand,
} from "../work/commands.ts";
import { MAX_WEB_ADDRESS_CHARS, type Place } from "../work/place.ts";
import {
  MAX_ASSUMPTIONS,
  MAX_EVIDENCE_LINES,
  MAX_GATE_NAME_CHARS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_INTENT_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  type Plan,
  PlanSchema,
} from "../work/plan.ts";
import { type Change, MAX_CHANGED_PATH_CHARS, MAX_NAMED_JUDGES } from "../work/risk.ts";
import {
  type Finding,
  MAX_DIAGNOSIS_ADVICE_CHARS,
  MAX_DIAGNOSIS_CAUSE_CHARS,
  MAX_DIAGNOSIS_EVIDENCE_CHARS,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  MAX_GATE_DETAIL_CHARS,
  MAX_PASSED_GATES,
  MAX_SESSION_CHARS,
} from "../work/run.ts";
import { MAX_NAMED_OUTSIDE_PATHS, type Outside } from "../work/step-paths.ts";
import type { TrunkOutcome } from "../work/trunk.ts";

/**
 * Commands whose every text is as long as its field holds, and whose lists are as long as theirs
 * hold: what a reviewer that writes a lot, a check with a long name and a planner of many steps
 * hand to a stream. A rule that makes the text of an event out of one of these has to make it fit.
 */

const FILLER = "x";

/** The text, made as long as its field holds. It starts as it did, so two texts stay two. */
export function filled(text: string, chars: number): string {
  return text.padEnd(chars, FILLER);
}

function every<Item>(count: number, item: (index: number) => Item): Item[] {
  return Array.from({ length: count }, (_, index) => item(index));
}

const summary = (text: string) => filled(text, MAX_SUMMARY_CHARS);

/**
 * A plan of this many steps, each with a title and instructions as long as they may be. A test
 * generates the number and not the plan, so that what it prints when it fails can be read.
 */
export function fullPlanOf(steps: number): Plan {
  return PlanSchema.parse(
    every(steps, (index) => ({
      title: filled(`Step ${index}`, MAX_TITLE_CHARS),
      instructions: filled(`Do part ${index}.`, MAX_INSTRUCTIONS_CHARS),
    })),
  );
}

const COUNTING_TEXT = every(MAX_INSTRUCTIONS_CHARS, (index) => ` ${index}`).join("");

export function planWithInstructionsOfLengths(lengths: readonly number[]): Plan {
  return PlanSchema.parse(
    lengths.map((length, index) => ({
      title: `Step ${index}`,
      instructions: `${index}:${COUNTING_TEXT}`.slice(0, length),
    })),
  );
}

/** The address with a question that makes it as long as the log keeps. Another address stays another. */
function fullPlace(place: Place): Place {
  const asked = `${place.address}?`;
  return { ...place, address: filled(asked, MAX_WEB_ADDRESS_CHARS) };
}

/**
 * More files than a reviewer is named, each under a folder whose name makes the path as long as
 * a path may be. The name of the file is kept, so the tier of the change is the one it had.
 */
function fullPaths(paths: readonly string[]): string[] {
  return paths.flatMap((path) =>
    every(MAX_NAMED_JUDGES + 1, (index) => {
      const folder = filled(`${index}`, MAX_CHANGED_PATH_CHARS - path.length - 1);
      return `${folder}/${path}`;
    }),
  );
}

function fullOutside(outside: Outside): Outside {
  const paths = fullPaths(outside.paths).slice(0, MAX_NAMED_OUTSIDE_PATHS);
  return { count: Math.max(outside.count, paths.length), paths };
}

function fullChange(change: Change): Change {
  const { tookFrom, runByGates } = change;
  return {
    ...change,
    paths: fullPaths(change.paths),
    ...(tookFrom ? { tookFrom: fullPaths(tookFrom) } : {}),
    ...(runByGates ? { runByGates: fullPaths(runByGates) } : {}),
  };
}

function fullFinding(finding: Finding): Finding {
  return {
    ...finding,
    path: filled(finding.path, MAX_FINDING_PATH_CHARS),
    problem: filled(finding.problem, MAX_FINDING_CHARS),
    evidence: filled(finding.evidence, MAX_FINDING_CHARS),
  };
}

function fullPlanning(outcome: PlanningOutcome): PlanningOutcome {
  if (outcome.kind !== "planned") return { ...outcome, why: summary(outcome.why) };
  const assumptions = every(MAX_ASSUMPTIONS, (index) => summary(`Assumption ${index}.`));
  return { ...outcome, assumptions };
}

function fullRun(outcome: RunOutcome): RunOutcome {
  if (outcome.kind === "succeeded") return { ...outcome, summary: summary(outcome.summary) };
  return { ...outcome, why: summary(outcome.why) };
}

function fullDiagnosis(outcome: DiagnosisOutcome): DiagnosisOutcome {
  if (outcome.kind !== "diagnosed") return { ...outcome, why: summary(outcome.why) };
  return {
    kind: "diagnosed",
    cause: filled(outcome.cause, MAX_DIAGNOSIS_CAUSE_CHARS),
    evidence: filled(outcome.evidence, MAX_DIAGNOSIS_EVIDENCE_CHARS),
    advice: filled(outcome.advice, MAX_DIAGNOSIS_ADVICE_CHARS),
  };
}

function fullGates(outcome: GateOutcome): GateOutcome {
  if (outcome.kind === "passed") {
    const { gates } = outcome;
    if (gates === undefined) return outcome;
    const longest = every(MAX_PASSED_GATES, (index) => filled(`gate-${index}`, MAX_GATE_NAME_CHARS));
    return { ...outcome, gates: longest };
  }
  return {
    ...outcome,
    gate: filled(outcome.gate, MAX_GATE_NAME_CHARS),
    detail: filled(outcome.detail, MAX_GATE_DETAIL_CHARS),
  };
}

function fullTrunk(outcome: TrunkOutcome): TrunkOutcome {
  if (outcome.kind === "passed") return outcome;
  if (outcome.kind === "unread") return { ...outcome, why: summary(outcome.why) };
  return {
    ...outcome,
    gate: filled(outcome.gate, MAX_GATE_NAME_CHARS),
    detail: filled(outcome.detail, MAX_GATE_DETAIL_CHARS),
  };
}

function fullFindings(findings: readonly Finding[]): Finding[] {
  const found = every(MAX_FINDINGS, () => findings).flat();
  return found.slice(0, MAX_FINDINGS).map(fullFinding);
}

function fullReview(outcome: ReviewOutcome): ReviewOutcome {
  if (outcome.kind === "approved") return outcome;
  if (outcome.kind !== "rejected") return { ...outcome, why: summary(outcome.why) };
  return { kind: "rejected", findings: fullFindings(outcome.findings) };
}

function fullSecondReading(outcome: SecondReadingOutcome): SecondReadingOutcome {
  switch (outcome.kind) {
    case "no_defect_found":
      return outcome;
    case "defects_found":
      return { ...outcome, findings: fullFindings(outcome.findings) };
    case "no_verdict":
    case "postponed":
      return { ...outcome, why: summary(outcome.why) };
  }
}

function fullDefectsTaken(outcome: DefectsTaken): DefectsTaken {
  return outcome.kind === "issue" ? { ...outcome, place: fullPlace(outcome.place) } : outcome;
}

/**
 * The same command with everything it says made as long as it may be. A request also says what it
 * rests on and where it was asked, as long as those may be. The steps of a plan are left as they
 * are: `fullPlanOf` gives a test the long ones.
 */
export function atItsLimits(command: StreamCommand): StreamCommand {
  switch (command.type) {
    case "OpenStream":
      return {
        ...command,
        intent: filled(command.intent, MAX_INTENT_CHARS),
        evidence: every(MAX_EVIDENCE_LINES, (index) => summary(`Measured ${index}.`)),
        askedIn: fullPlace({ address: "https://forge.test/shop/issues/1", number: 1 }),
      };
    case "PlanStream":
      return { ...command, intent: filled(command.intent, MAX_INTENT_CHARS) };
    case "ReportPlan":
      return { ...command, outcome: fullPlanning(command.outcome) };
    case "ReportRun": {
      const { session } = command;
      return {
        ...command,
        outcome: fullRun(command.outcome),
        ...(session === undefined ? {} : { session: filled(session, MAX_SESSION_CHARS) }),
      };
    }
    case "ReportDiagnosis":
      return { ...command, outcome: fullDiagnosis(command.outcome) };
    case "ReportGates":
      return { ...command, outcome: fullGates(command.outcome) };
    case "ReportChange":
      return { ...command, change: fullChange(command.change) };
    case "ReportReview":
      return { ...command, outcome: fullReview(command.outcome) };
    case "ReportSecondReading":
      return { ...command, outcome: fullSecondReading(command.outcome) };
    case "ReportDefectsTaken":
      return { ...command, outcome: fullDefectsTaken(command.outcome) };
    case "ReportEffectFailure":
      return { ...command, why: summary(command.why) };
    case "CancelStream":
      return command.why === undefined ? command : { ...command, why: summary(command.why) };
    case "AfterEnded":
      return { ...command, cameAfter: StreamIdSchema.parse(filled(command.cameAfter, ID_MAX_CHARS)) };
    case "RecordChange":
      return { ...command, record: fullPlace(command.record) };
    case "ReportSeal":
      return command.outside === undefined ? command : { ...command, outside: fullOutside(command.outside) };
    case "ReportTrunk":
      return { ...command, outcome: fullTrunk(command.outcome) };
    case "StartWork":
    case "ReportLocalGatesPassed":
    case "ReportIntegration":
    case "ResumeStream":
    case "AuthorizeStream":
      return command;
  }
}
