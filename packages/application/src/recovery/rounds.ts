import {
  ABSENT,
  dollarsAndCents,
  evolve,
  type Finding,
  isUnheldRoundBesideChecks,
  type Plan,
  type RunUsage,
  type StreamState,
} from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import { describeRefusal, describeWhyMendWentWhole, listPartsOfDiagnosis } from "../briefs/failures-told.ts";
import { ranBy } from "../log/who-ran.ts";
import type { StoredEvent } from "../ports.ts";
import { countWithNoun, oneLine } from "../shared/text.ts";
import { describeHowAttemptEnded } from "./diagnose-brief.ts";

export const MAX_PATHS_TOLD_OF_STEP = 30;
export const MAX_PATH_TOLD_CHARS = 200;

type Body = StoredEvent["body"];
type BodyOf<Type extends Body["type"]> = Extract<Body, { readonly type: Type }>;

export type Round = { readonly title: string; readonly lines: readonly string[] };

export type ToldBesideRounds = {
  readonly pathsOfLastSeals: ReadonlyMap<StoredEvent, readonly string[]> | "not_read";
  readonly standing: ReadonlySet<StoredEvent | undefined>;
};

function nameStep(plan: Plan, step: number): string {
  const titles = plan.slice(step, step + 1).map(({ title }) => ` (${title})`);
  return `step ${step + 1}${titles.join("")}`;
}

const CONFLICT =
  "The trunk took other work that changed the same lines, so the committed change went back to be repaired on top of it";

const PUT_ON_TRUNK =
  "The committed change was put on top of the trunk, which had taken other work, so its commits have other names since";

const LAST_GATES = "The last gates before the trunk, asked of the whole change";

const OWED_ROUND =
  "The checks at the project's remote, asked of the whole change before the trunk, since a mend by tests alone had put them off";

const CHECKS_BESIDE_LAST_GATES =
  "The checks at the project's remote, asked of the whole change at the same time as the last gates before the trunk";

const AFTER_CLASH = ", once the trunk had taken other work that changed the same lines";

function titleRoundOpenedBy(body: Body, plan: Plan): string | undefined {
  switch (body.type) {
    case "RunStarted":
      return `A run of ${nameStep(plan, body.step)}, attempt ${body.attempt}, by ${ranBy(body)}`;
    case "DiagnosisStarted":
      return `A diagnosis of why ${nameStep(plan, body.step)} does not pass`;
    case "ReplanningStarted":
      return `A new plan of ${nameStep(plan, body.step)} and of every step after it`;
    case "AnalystAsked":
      return `An analyst, asked when the work had spent ${dollarsAndCents(body.spentMicroUsd)} and its forecast was ${dollarsAndCents(body.forecast.costMicroUsd)}`;
    case "AnalystAskedAtLadderEnd":
      return `An analyst, asked when ${nameStep(plan, body.step)} had used every try${body.feedback.kind === "conflict" ? AFTER_CLASH : ""}`;
    case "ChangeAssessed":
      return body.reviewer === undefined ? undefined : "A review of the whole change";
    case "StreamRebased":
      return PUT_ON_TRUNK;
    case "EntryGatesAwaited":
      return LAST_GATES;
    case "OwedRoundAwaited":
      return OWED_ROUND;
    case "StepRetryGranted":
      return body.feedback.kind === "conflict" ? CONFLICT : undefined;
    default:
      return undefined;
  }
}

function describeCostAndEnd({ costMicroUsd }: RunUsage, ending: string): string {
  return `At a cost of ${dollarsAndCents(costMicroUsd)}, ${ending}`;
}

function describePlaceGiven({ agentBegan, usage }: BodyOf<"PlaceGiven">): string {
  const ending = `it was ended ${agentBegan ? "" : "before its agent began, "}to give its place to other work, and is made again.`;
  return usage === undefined ? `At no cost, ${ending}` : describeCostAndEnd(usage, ending);
}

function describeEndOfRun(body: Body): string | undefined {
  switch (body.type) {
    case "RunSucceeded":
      return describeCostAndEnd(body.usage, `it ended its work and said: ${body.summary}`);
    case "RunFailed":
      return describeCostAndEnd(body.usage, describeHowAttemptEnded({ kind: "run_failed", why: body.why }));
    case "RunOutOfReach":
      return describeCostAndEnd(body.usage, describeHowAttemptEnded({ kind: "out_of_reach", why: body.why }));
    case "RunPastLimit":
      return describeCostAndEnd(
        body.usage,
        describeHowAttemptEnded({ kind: "past_limit", timeWentTo: body.timeWentTo }),
      );
    case "RunWithoutTurn":
      return describeCostAndEnd(body.usage, `it ended before its agent had a turn: ${body.why}`);
    case "RunBlockedOutside":
      return describeCostAndEnd(
        body.usage,
        `it said that what stopped it is outside this folder: ${body.why}`,
      );
    case "RunPostponed":
      return describeCostAndEnd(body.usage, `it was put off by its runtime: ${body.why}`);
    case "PlaceGiven":
      return body.work === undefined ? describePlaceGiven(body) : undefined;
    case "RequestCalledInvalid":
      return body.work === "run"
        ? describeCostAndEnd(body.usage, `it was put off because its request was called invalid: ${body.why}`)
        : undefined;
    case "SetupCouldNotRun":
      return `It did not start: the setup command ${body.gate} could not run. What was said of it:\n${body.detail}`;
    case "WorkStopped":
      return describeCostAndEnd(body.usage, "it was stopped before it ended.");
    case "StreamParked":
      return body.reason === "effect_failed" ? `The work stopped there: ${body.detail}` : undefined;
    default:
      return undefined;
  }
}

const WORD_OF_PASSED_ROUND: Readonly<Record<BodyOf<"GatesPassed">["purpose"], string>> = {
  step: "Every check passed.",
  change: "The checks at the project's remote passed the whole change.",
  integration: "Every check passed.",
  entry: "The last gates before the trunk passed the whole change.",
};

function describeWayOfMend({ way }: BodyOf<"MendWent">): string {
  return way.kind === "short"
    ? "Tests alone mended what the checks had refused, and every wrong change was noticed then."
    : `The refusal of the whole change is mended with every check again: ${describeWhyMendWentWhole(way.why)}.`;
}

function describeWordOfChecks(event: StoredEvent, { standing }: ToldBesideRounds): string | undefined {
  const { body } = event;
  switch (body.type) {
    case "GatesPassed":
      return WORD_OF_PASSED_ROUND[body.purpose];
    case "GatesFailed":
      return standing.has(event)
        ? `The check ${body.gate} refused the work. What it printed is told below, with what is left.`
        : describeRefusal(body);
    case "GatesAskedAgain":
      return `The check ${body.gate} refused the work, and was asked again on the same work before that counted.`;
    case "GatesCouldNotRun":
      return `The check ${body.gate} could not run. What was said of it:\n${body.detail}`;
    case "ShortMendOpened":
      return `No test noticed a wrong change at ${countWithNoun(body.lines.length, "line")}, few enough for tests alone to mend.`;
    case "MendWent":
      return describeWayOfMend(body);
    default:
      return undefined;
  }
}

export function listFilesTold(paths: readonly string[], count: number): string[] {
  const told = paths
    .slice(0, MAX_PATHS_TOLD_OF_STEP)
    .map((path) => `- ${clipTo(oneLine(path), MAX_PATH_TOLD_CHARS)}`);
  const left = count - told.length;
  return left === 0 ? told : [...told, `${left} more are not shown.`];
}

function describeSeal(event: StoredEvent, commit: string, { pathsOfLastSeals }: ToldBesideRounds): string {
  const sealed = `The step was committed as ${commit}`;
  if (pathsOfLastSeals === "not_read") return `${sealed}.`;
  const paths = pathsOfLastSeals.get(event);
  if (paths === undefined) return `${sealed}, and was repaired or planned again later.`;
  if (paths.length === 0) return `${sealed}. The branch shows no file that this step alone changed.`;
  const changed = `${sealed}, which changed ${countWithNoun(paths.length, "file")}:`;
  return [changed, ...listFilesTold(paths, paths.length)].join("\n");
}

function listProblems(findings: readonly Finding[]): string {
  return findings.map(({ path, problem }) => `- ${path}: ${problem}`).join("\n");
}

function describeEndOfReview(event: StoredEvent, { standing }: ToldBesideRounds): string | undefined {
  const { body } = event;
  switch (body.type) {
    case "ReviewPassed":
      return describeCostAndEnd(body.usage, "it found no problem.");
    case "ReviewRejected": {
      const found = countWithNoun(body.findings.length, "problem");
      return describeCostAndEnd(
        body.usage,
        standing.has(event)
          ? `it found ${found}, told below, with what is left.`
          : `it found ${found}:\n${listProblems(body.findings)}`,
      );
    }
    case "ReviewFailed":
      return describeCostAndEnd(body.usage, `it ended without a verdict: ${body.why}`);
    default:
      return undefined;
  }
}

function describeNewPlan({ steps, usage, forecast }: BodyOf<"StreamReplanned">): string {
  const titles = steps.map(({ title }) => `- ${title}`);
  const cost =
    forecast === undefined
      ? []
      : [`The whole work was then forecast to cost ${dollarsAndCents(forecast.costMicroUsd)}.`];
  return [describeCostAndEnd(usage, "it put these steps in their place:"), ...titles, ...cost].join("\n");
}

function describeAnswerOfReader(body: Body): string | undefined {
  switch (body.type) {
    case "StepDiagnosed":
      return `${describeCostAndEnd(body.usage, "it answered.")}\n${listPartsOfDiagnosis(body)}`;
    case "DiagnosisFailed":
      return describeCostAndEnd(body.usage, `it ended without a cause: ${body.why}`);
    case "StreamReplanned":
      return describeNewPlan(body);
    case "ReplanningFailed":
      return describeCostAndEnd(body.usage, `it ended without a plan: ${body.why}`);
    case "AnalystSaidGoOn":
      return describeCostAndEnd(
        body.usage,
        `it had the work go on, with a new forecast of ${dollarsAndCents(body.forecast.costMicroUsd)}: ${body.why}`,
      );
    case "AnalystSaidReplan":
      return describeCostAndEnd(body.usage, `it had the rest planned again: ${body.why}`);
    case "AnalystSaidEnd":
      return describeCostAndEnd(body.usage, `it ended the work, which was taken up again since: ${body.why}`);
    case "AnalystSaidGoOnAtLadderEnd":
      return describeCostAndEnd(body.usage, `it gave the step its attempts anew: ${body.why}`);
    case "AnalystSaidStopAtLadderEnd":
      return describeCostAndEnd(
        body.usage,
        `it stopped the work for a person, and it was taken up again since: ${body.why}`,
      );
    case "AnalystFailed":
      return describeCostAndEnd(body.usage, `it gave no answer that could be used: ${body.why}`);
    default:
      return undefined;
  }
}

function describeWhatRoundGained(event: StoredEvent, told: ToldBesideRounds): string | undefined {
  const { body } = event;
  if (body.type === "StepSealed") return describeSeal(event, body.commit, told);
  return (
    describeEndOfRun(body) ??
    describeWordOfChecks(event, told) ??
    describeEndOfReview(event, told) ??
    describeAnswerOfReader(body)
  );
}

function planAfter(plan: Plan, body: Body): Plan {
  if (body.type === "StreamPlanned") return body.plan;
  return body.type === "StreamReplanned" ? [...plan.slice(0, body.step), ...body.steps] : plan;
}

type RoundBeingTold = { readonly title: string; readonly lines: string[] };

function openRoundOfChecksBeside(state: StreamState): RoundBeingTold | undefined {
  return isUnheldRoundBesideChecks(state) ? { title: CHECKS_BESIDE_LAST_GATES, lines: [] } : undefined;
}

function isSaidOfIntegration(body: Body): boolean {
  if (body.type === "ShortMendOpened" || body.type === "MendWent") return true;
  return "purpose" in body && body.purpose === "integration";
}

export function listRoundsOfWork(history: readonly StoredEvent[], told: ToldBesideRounds): Round[] {
  const rounds: RoundBeingTold[] = [];
  let checksBesideLastGates: RoundBeingTold | undefined;
  let state: StreamState = ABSENT;
  let plan: Plan = [];
  for (const event of history) {
    state = evolve(state, event.body);
    const title = titleRoundOpenedBy(event.body, plan);
    if (title !== undefined) {
      checksBesideLastGates = openRoundOfChecksBeside(state);
      if (checksBesideLastGates !== undefined) rounds.push(checksBesideLastGates);
      rounds.push({ title, lines: [] });
    }
    const gained = describeWhatRoundGained(event, told);
    const ofChecks = isSaidOfIntegration(event.body) ? checksBesideLastGates : undefined;
    if (gained !== undefined) (ofChecks ?? rounds.at(-1))?.lines.push(gained);
    plan = planAfter(plan, event.body);
  }
  return rounds;
}
