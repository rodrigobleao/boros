import { type Clashing, MAX_NAMED_CLASHING_PATHS } from "../plan/clashing-paths.ts";
import {
  MAX_PART_OF_BOROS_NAME_CHARS,
  MAX_PART_OF_BOROS_PATH_CHARS,
  MAX_PART_OF_BOROS_PATHS,
  type PartOfBoros,
} from "../plan/part-of-boros.ts";
import { MAX_WEB_ADDRESS_CHARS, type Place } from "../plan/place.ts";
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
} from "../plan/plan.ts";
import { type Change, MAX_CHANGED_PATH_CHARS, MAX_NAMED_JUDGES } from "../plan/risk.ts";
import {
  type Finding,
  type GateFailure,
  MAX_DIAGNOSIS_ADVICE_CHARS,
  MAX_DIAGNOSIS_CAUSE_CHARS,
  MAX_DIAGNOSIS_EVIDENCE_CHARS,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  MAX_PASSED_GATES,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MAX_SESSION_CHARS,
} from "../plan/run.ts";
import { MAX_NAMED_OUTSIDE_PATHS, type Outside } from "../plan/step-paths.ts";
import { EffectIdSchema, ID_MAX_CHARS, type StreamId, StreamIdSchema } from "../shared/ids.ts";
import {
  type AnalysisOutcome,
  type DiagnosisOutcome,
  type GateOutcome,
  type IntegrationOutcome,
  isToldOfRemoteChecks,
  type PlanningOutcome,
  type ReviewOutcome,
  type RunOutcome,
  type StreamCommand,
} from "../state/commands.ts";
import { MAX_LOST_OUTPUT_END_CHARS, MAX_SIGNAL_NAME_CHARS } from "../state/processes-ended.ts";
import type { TrunkOutcome } from "../state/trunk.ts";
import { fillToldOfRemoteChecks } from "./asked-by-nothing.ts";
import { enterWithAsManyAsMay } from "./walk-integration.ts";
import { fullUnnoticedChanges } from "./walk-mends.ts";
import { fullTimes } from "./walk-times.ts";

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

function fullStreamId(id: StreamId): StreamId {
  return StreamIdSchema.parse(filled(id, ID_MAX_CHARS));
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

function fullCountedPaths(counted: Outside | Clashing, most: number): Outside & Clashing {
  const paths = fullPaths(counted.paths).slice(0, most);
  return { count: Math.max(counted.count, paths.length), paths };
}

function fullIntegration(outcome: IntegrationOutcome): IntegrationOutcome {
  if (outcome.kind === "merged") return { ...outcome, ...enterWithAsManyAsMay(outcome) };
  if (outcome.kind !== "conflict" || outcome.clashing === undefined) return outcome;
  return { ...outcome, clashing: fullCountedPaths(outcome.clashing, MAX_NAMED_CLASHING_PATHS) };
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

function fullPartOfBoros(holder: { readonly partOfBoros?: PartOfBoros | undefined }): {
  partOfBoros?: PartOfBoros;
} {
  if (holder.partOfBoros === undefined) return {};
  const { kind, name } = holder.partOfBoros;
  const paths = every(MAX_PART_OF_BOROS_PATHS, (index) => filled(`${index}/`, MAX_PART_OF_BOROS_PATH_CHARS));
  return { partOfBoros: { kind, name: filled(name, MAX_PART_OF_BOROS_NAME_CHARS), paths } };
}

function fullFinding(finding: Finding): Finding {
  return {
    ...finding,
    path: filled(finding.path, MAX_FINDING_PATH_CHARS),
    problem: filled(finding.problem, MAX_FINDING_CHARS),
    evidence: filled(finding.evidence, MAX_FINDING_CHARS),
    ...fullPartOfBoros(finding),
  };
}

function fullPlanning(outcome: PlanningOutcome): PlanningOutcome {
  if (outcome.kind !== "planned") return { ...outcome, why: summary(outcome.why) };
  const assumptions = every(MAX_ASSUMPTIONS, (index) => summary(`Assumption ${index}.`));
  return { ...outcome, assumptions };
}

function fullGateFailure({ gate, detail }: GateFailure): GateFailure {
  return { gate: filled(gate, MAX_GATE_NAME_CHARS), detail: filled(detail, MAX_REMOTE_REFUSAL_DETAIL_CHARS) };
}

function fullRun(outcome: RunOutcome): RunOutcome {
  if (outcome.kind === "succeeded") {
    return { ...outcome, summary: summary(outcome.summary), ...fullPartOfBoros(outcome) };
  }
  if (outcome.kind === "setup_could_not_run") return { ...outcome, ...fullGateFailure(outcome) };
  if (outcome.kind === "failed") {
    return { ...outcome, why: summary(outcome.why), ...fullPartOfBoros(outcome) };
  }
  return { ...outcome, why: summary(outcome.why) };
}

function fullDiagnosis(outcome: DiagnosisOutcome): DiagnosisOutcome {
  if (outcome.kind !== "diagnosed") return { ...outcome, why: summary(outcome.why) };
  return {
    kind: "diagnosed",
    cause: filled(outcome.cause, MAX_DIAGNOSIS_CAUSE_CHARS),
    evidence: filled(outcome.evidence, MAX_DIAGNOSIS_EVIDENCE_CHARS),
    advice: filled(outcome.advice, MAX_DIAGNOSIS_ADVICE_CHARS),
    ...fullPartOfBoros(outcome),
  };
}

function fullAnalysis(outcome: AnalysisOutcome): AnalysisOutcome {
  return { ...outcome, why: summary(outcome.why) };
}

function fullGates(outcome: GateOutcome): GateOutcome {
  if (outcome.kind === "passed") {
    const gates = every(MAX_PASSED_GATES, (index) => filled(`gate-${index}`, MAX_GATE_NAME_CHARS));
    return outcome.gates === undefined ? outcome : { ...outcome, gates };
  }
  if (outcome.kind === "could_not_run") return { ...outcome, ...fullGateFailure(outcome) };
  return { ...outcome, ...fullGateFailure(outcome), ...fullUnnoticedChanges(outcome) };
}

function fullTrunk(outcome: TrunkOutcome): TrunkOutcome {
  if (outcome.kind === "passed") {
    const { standsOn } = outcome;
    return standsOn === undefined ? outcome : { ...outcome, standsOn: fullPlace(standsOn) };
  }
  if (outcome.kind === "unread") return { ...outcome, why: summary(outcome.why) };
  return {
    ...outcome,
    gate: filled(outcome.gate, MAX_GATE_NAME_CHARS),
    detail: filled(outcome.detail, MAX_REMOTE_REFUSAL_DETAIL_CHARS),
  };
}

function fullReview(outcome: ReviewOutcome): ReviewOutcome {
  if (outcome.kind === "approved") return outcome;
  if (outcome.kind !== "rejected") return { ...outcome, why: summary(outcome.why) };
  const found = every(MAX_FINDINGS, () => outcome.findings).flat();
  return { kind: "rejected", findings: found.slice(0, MAX_FINDINGS).map(fullFinding) };
}

function withFullSession<Command extends { readonly session?: string | undefined }>(command: Command) {
  const { session } = command;
  return session === undefined ? command : { ...command, session: filled(session, MAX_SESSION_CHARS) };
}

type StartLost = Extract<StreamCommand, { type: "RecordWorkStartLost" }>;

function fullStartLost({ effect, ending, outputEnd, ...told }: StartLost): StartLost {
  const signal = ending.kind === "signal" ? { signal: ending.signal.padEnd(MAX_SIGNAL_NAME_CHARS, "X") } : {};
  return {
    ...told,
    effect: EffectIdSchema.parse(filled(effect, ID_MAX_CHARS)),
    ending: { ...ending, ...signal },
    ...(outputEnd === undefined ? {} : { outputEnd: filled(outputEnd, MAX_LOST_OUTPUT_END_CHARS) }),
  };
}

/**
 * The same command with everything it says made as long as it may be. A request also says what it
 * rests on and where it was asked, as long as those may be. The steps of a plan are left as they
 * are: `fullPlanOf` gives a test the long ones.
 */
export function atItsLimits(command: StreamCommand): StreamCommand {
  if (isToldOfRemoteChecks(command)) return fillToldOfRemoteChecks(command);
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
      return { ...withFullSession(command), outcome: fullPlanning(command.outcome) };
    case "ReportRun":
      return { ...withFullSession(command), outcome: fullRun(command.outcome) };
    case "ReportDiagnosis":
      return { ...withFullSession(command), outcome: fullDiagnosis(command.outcome) };
    case "ReportAnalysis":
      return { ...withFullSession(command), outcome: fullAnalysis(command.outcome) };
    case "ReportGates":
      return { ...command, outcome: { ...fullGates(command.outcome), ...fullTimes(command.outcome) } };
    case "ReportLocalGatesPassed":
      return { ...command, ...fullTimes(command) };
    case "ReportChange":
      return { ...command, change: fullChange(command.change) };
    case "ReportReview":
      return { ...withFullSession(command), outcome: fullReview(command.outcome) };
    case "ReportEffectFailure":
      return { ...command, why: summary(command.why) };
    case "CancelStream":
      return command.why === undefined ? command : { ...command, why: summary(command.why) };
    case "AfterEnded": {
      const { cameAfter, chainRoot } = command;
      return {
        ...command,
        cameAfter: fullStreamId(cameAfter),
        ...(chainRoot === undefined ? {} : { chainRoot: { ...chainRoot, id: fullStreamId(chainRoot.id) } }),
      };
    }
    case "ReplaceAfter":
      return {
        ...command,
        replaced: fullStreamId(command.replaced),
        replacement: fullStreamId(command.replacement),
      };
    case "RecordChange":
      return { ...command, record: fullPlace(command.record) };
    case "RecordProcessesEnded":
      return { ...command, effect: EffectIdSchema.parse(filled(command.effect, ID_MAX_CHARS)) };
    case "RecordWorkStartLost":
      return fullStartLost(command);
    case "ReportSeal":
      return command.outside === undefined
        ? command
        : { ...command, outside: fullCountedPaths(command.outside, MAX_NAMED_OUTSIDE_PATHS) };
    case "ReportIntegration":
      return { ...command, outcome: fullIntegration(command.outcome) };
    case "ReportTrunk":
      return { ...command, outcome: fullTrunk(command.outcome) };
    case "StartWork":
    case "ResumeStream":
    case "AuthorizeStream":
    case "SayUrgency":
    case "GivePlace":
      return command;
  }
}
