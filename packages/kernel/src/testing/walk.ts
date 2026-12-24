import type { Policy } from "../policy/policy.ts";
import { InstantSchema } from "../shared/instant.ts";
import type { StreamCommand } from "../work/commands.ts";
import { decide } from "../work/decide.ts";
import type { StreamEvent } from "../work/events.ts";
import { evolve } from "../work/evolve.ts";
import { CommitIdSchema, NOTHING_ASKED, type Plan } from "../work/plan.ts";
import type { Change } from "../work/risk.ts";
import { NO_USAGE, type RunUsage } from "../work/run.ts";
import { ABSENT, type StreamState } from "../work/state.ts";
import { FIRST_READING } from "../work/trunk.ts";

/**
 * A walk drives a stream with commands chosen from a list of numbers, so a property test can explore
 * the state machine deeply: at each turn the number picks one of the commands that make sense for
 * the current state, or one that does not.
 */

export type Turn = {
  readonly before: StreamState;
  readonly command: StreamCommand;
  readonly events: readonly StreamEvent[];
  readonly after: StreamState;
};

export function commitNumber(n: number) {
  return CommitIdSchema.parse(n.toString(16).padStart(40, "0"));
}

/** One run in this many is costly. The others cost little, so most walks get far before they run out of money. */
const COSTLY_EVERY = 6;
const COSTLY_MICRO_USD = 1_500_000;
const USUAL_MICRO_USD = 20_000;

/** What a run of the walk consumed, decided by the turn: usually little, now and then a lot. */
export function usageAt(turn: number): RunUsage {
  const costMicroUsd = turn % COSTLY_EVERY === 0 ? COSTLY_MICRO_USD : USUAL_MICRO_USD;
  return { ...NO_USAGE, inputTokens: turn, outputTokens: 1, costMicroUsd, turns: 1 };
}

/** Each turn of a walk is one second, so a postponement of a few turns ends inside the walk. */
export function instantAt(turn: number) {
  return InstantSchema.parse(turn * 1_000);
}

/** What gates that refuse the work say, different at each turn so that one refusal is told from another. */
function refusalAt(turn: number) {
  return { kind: "failed", gate: "tests", detail: `1 test failed at turn ${turn}` } as const;
}

/**
 * What a stream may have changed, from text that nobody runs to a secret. The first needs no
 * review. The last two touch what judges a change: a test that lost lines, and the guide for agents.
 */
export const CHANGES: readonly Change[] = [
  { paths: ["README.md"], lines: 4 },
  { paths: ["src/model.ts", "src/model.test.ts"], lines: 60 },
  { paths: ["src/model.ts", "package.json"], lines: 12 },
  { paths: [".env.production"], lines: 1 },
  { paths: ["src/model.ts"], lines: 900 },
  { paths: ["README.md"], lines: 3, omitted: 2 },
  { paths: ["src/model.ts", "src/model.test.ts"], lines: 14, tookFrom: ["src/model.test.ts"] },
  { paths: ["AGENTS.md"], lines: 3 },
];

export const FINDING = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

/** A walk knows this many places for the record of a change: a stream is told the same one again, and another one. */
const RECORD_PLACES = 2;

/** Where whoever opened the record of the change says it is seen, decided by the turn. */
export function recordAt(turn: number): StreamCommand {
  const number = (turn % RECORD_PLACES) + 1;
  return { type: "RecordChange", record: { address: `https://forge.test/shop/pull/${number}`, number } };
}

/** The number of the last thing the stream asked for. */
export function askOf(state: StreamState): number {
  return "ask" in state ? state.ask : NOTHING_ASKED;
}

/** What whoever is asked why a step keeps failing answers in a walk. */
export const DIAGNOSIS = {
  cause: "The step asks for a price in cents and the model keeps it in dollars.",
  evidence: "src/model.ts:12 multiplies by 100 and the test at src/model.test.ts:30 expects 5.02.",
  advice: "Keep the price in cents from the first line, and convert only where it is shown.",
};

/** The plan that a planner of a walk gives when the test did not say one. */
const SOME_PLAN: Plan = [{ title: "Do the work", instructions: "Do it." }];

/** What a planner could send back, for the first plan of a stream or for a new plan of what is left. */
function plannings(ask: number, turn: number, plan: Plan): StreamCommand[] {
  const told = { type: "ReportPlan", ask, usage: usageAt(turn) } as const;
  const until = instantAt(turn + 3);
  return [
    { ...told, outcome: { kind: "planned", plan, assumptions: ["The price is in cents."] } },
    { ...told, outcome: { kind: "failed", why: "the planner gave no plan" } },
    { ...told, outcome: { kind: "postponed", until, why: "out of quota" } },
  ];
}

/**
 * What the checks could say of the trunk after a merge, at a reading: it passed, a check refused it,
 * or nothing judged it. A stream whose trunk was read is told again what it was told at its first.
 */
export function trunkReports(
  state: Extract<StreamState, { status: "merged" }>,
  turn: number,
): StreamCommand[] {
  const reading = state.trunk.kind === "asked" ? state.trunk.reading : FIRST_READING;
  const told = { type: "ReportTrunk", commit: state.commit, reading } as const;
  return [
    { ...told, outcome: { kind: "passed" } },
    { ...told, outcome: { kind: "refused", gate: "tests", detail: `1 test failed at turn ${turn}` } },
    { ...told, outcome: { kind: "unread", why: "no check was started for it" } },
  ];
}

/** The reports that whatever the stream is waiting for could send back. `plan` is what a planner answers. */
export function answers(state: StreamState, turn: number, plan: Plan = SOME_PLAN): StreamCommand[] {
  const ask = askOf(state);
  switch (state.status) {
    case "queued":
    case "ready":
      return [{ type: "StartWork" }];
    case "planning":
    case "replanning":
      return plannings(ask, turn, plan);
    case "running": {
      const ran = { type: "ReportRun", ask, usage: usageAt(turn) } as const;
      const until = instantAt(turn + 3);
      return [
        { ...ran, outcome: { kind: "succeeded", summary: "done" }, session: `session-${turn}` },
        { ...ran, outcome: { kind: "failed", why: "the agent gave up" } },
        { ...ran, outcome: { kind: "postponed", until, why: "out of quota" }, session: `session-${turn}` },
      ];
    }
    case "diagnosing": {
      const told = { type: "ReportDiagnosis", ask, usage: usageAt(turn) } as const;
      const until = instantAt(turn + 3);
      return [
        { ...told, outcome: { kind: "diagnosed", ...DIAGNOSIS } },
        { ...told, outcome: { kind: "failed", why: "the diagnosis gave no cause" } },
        { ...told, outcome: { kind: "postponed", until, why: "out of quota" } },
      ];
    }
    case "verifying":
    case "reverifying":
      return [
        { type: "ReportGates", ask, outcome: { kind: "passed" } },
        { type: "ReportGates", ask, outcome: refusalAt(turn) },
      ];
    case "sealing":
      return [{ type: "ReportSeal", ask, commit: commitNumber(turn) }];
    case "assessing":
      return CHANGES.map((change) => ({ type: "ReportChange", ask, change }));
    case "reviewing": {
      const reviewed = { type: "ReportReview", ask, usage: usageAt(turn) } as const;
      return [
        { ...reviewed, outcome: { kind: "approved" } },
        { ...reviewed, outcome: { kind: "rejected", findings: [FINDING] } },
        { ...reviewed, outcome: { kind: "failed", why: "the reviewer gave no verdict" } },
        { ...reviewed, outcome: { kind: "postponed", until: instantAt(turn + 3), why: "out of quota" } },
      ];
    }
    case "stopping":
      // The work that was told to stop still answers, under the number the stream waits on.
      return answers({ ...state.at, ask }, turn, plan);
    case "integrating":
      return [
        { type: "ReportIntegration", ask, outcome: { kind: "merged", commit: state.head } },
        { type: "ReportIntegration", ask, outcome: { kind: "rebased", head: commitNumber(turn) } },
        { type: "ReportIntegration", ask, outcome: { kind: "conflict" } },
        // The record of the change is opened while the trunk is asked, and the stream waits for none of it.
        recordAt(turn),
      ];
    case "merged":
      return trunkReports(state, turn);
    default:
      return [];
  }
}

/** The reports of the ask before this one: what a second delivery of an old report looks like. */
function lateAnswers(state: StreamState, turn: number, plan: Plan): StreamCommand[] {
  if (!("ask" in state) || state.ask <= 1) return [];
  return answers({ ...state, ask: state.ask - 1 }, turn, plan);
}

/** A commit that no walk ever seals: what someone names when they looked at another change. */
const ANOTHER_COMMIT = CommitIdSchema.parse("f".repeat(40));

/**
 * What whoever answers for the work may tell a stream at any moment: stop, go on, enter the trunk,
 * or enter the trunk with the commit that they looked at, which is not the one that the stream keeps.
 */
export function steering(): StreamCommand[] {
  return [
    { type: "ResumeStream" },
    { type: "AuthorizeStream" },
    { type: "CancelStream", why: "no longer wanted" },
    { type: "AuthorizeStream", head: ANOTHER_COMMIT },
  ];
}

/**
 * Commands that may arrive at any moment, whether the stream waits for them or not: the request
 * again, a start, the failure of what it waits for, a report of each kind for the ask it waits on,
 * where the record of its change is, reports of the ask before, and what whoever answers for the
 * work may say.
 */
function noise(state: StreamState, plan: Plan, turn: number): StreamCommand[] {
  const ask = Math.max(askOf(state), 1);
  const usage = usageAt(turn);
  return [
    { type: "PlanStream", intent: "the same request again", plan },
    { type: "OpenStream", intent: "the same request again" },
    { type: "ReportPlan", ask, outcome: { kind: "planned", plan, assumptions: [] }, usage },
    { type: "StartWork" },
    { type: "ReportEffectFailure", ask, why: "the adapter failed" },
    { type: "ReportSeal", ask, commit: commitNumber(turn) },
    { type: "ReportChange", ask, change: { paths: ["README.md"], lines: 1 } },
    { type: "ReportReview", ask, outcome: { kind: "approved" }, usage },
    { type: "ReportDiagnosis", ask, outcome: { kind: "diagnosed", ...DIAGNOSIS }, usage },
    { type: "ReportRun", ask, outcome: { kind: "succeeded", summary: "out of place" }, usage },
    { type: "ReportGates", ask, outcome: { kind: "passed" } },
    recordAt(turn),
    { type: "ReportTrunk", commit: commitNumber(turn), reading: FIRST_READING, outcome: { kind: "passed" } },
    ...lateAnswers(state, turn, plan),
    ...steering(),
  ];
}

export function apply(state: StreamState, command: StreamCommand, policy: Policy): Turn {
  const decision = decide(state, command, policy);
  const events = decision.ok ? decision.value : [];
  return { before: state, command, events, after: events.reduce(evolve, state) };
}

function pick<T>(options: readonly T[], choice: number): T | undefined {
  return options[choice % options.length];
}

/** One turn in this many is a command that the stream does not wait for. More than that and a walk never gets far. */
const NOISE_EVERY = 5;

/** Of the turns that answer what the stream waits for, this many in eight take the answer that moves it on. */
const FORWARD_IN_EIGHT = 5;
const EIGHT = 8;

/**
 * A command out of place. A parked stream is told to go on half of the times, so that a walk also
 * explores what a stream does after it was taken up again.
 */
function outOfPlaceAt(state: StreamState, plan: Plan, turn: number, rest: number) {
  const takenUp = state.status === "parked" && rest % 2 === 0;
  return pick(takenUp ? steering() : noise(state, plan, turn), Math.floor(rest / 2));
}

/**
 * The command of a turn. Most turns answer what the stream waits for, and most of those with the
 * answer that moves it on, so that a walk reaches the later states of a stream. With noise, some
 * turns bring a command out of place instead, and so does every turn of a stream that waits for
 * nothing.
 */
function commandAt(state: StreamState, plan: Plan, turn: number, choice: number, withNoise: boolean) {
  const expected = answers(state, turn, plan);
  const outOfPlace = withNoise && (choice % NOISE_EVERY === 0 || expected.length === 0);
  const rest = Math.floor(choice / NOISE_EVERY);
  if (outOfPlace) return outOfPlaceAt(state, plan, turn, rest);
  return rest % EIGHT < FORWARD_IN_EIGHT ? expected[0] : pick(expected, Math.floor(rest / EIGHT));
}

/** One walk in this many starts from an intent that boros plans, instead of from steps already written. */
const PLANNED_BY_BOROS_EVERY = 3;

/**
 * How a walk starts: with the steps written by whoever asks or, when the first number says so, with
 * an intent alone. A walk of zeros starts with its steps written.
 */
function opening(plan: Plan, choices: readonly number[]): StreamCommand {
  const byBoros = (choices[0] ?? 0) % PLANNED_BY_BOROS_EVERY === PLANNED_BY_BOROS_EVERY - 1;
  return byBoros
    ? { type: "OpenStream", intent: "a request" }
    : { type: "PlanStream", intent: "a request", plan };
}

/** Lets each number choose the next command of a stream as it is. `told` says each command as the stream gets it. */
export function walkFrom(
  state: StreamState,
  plan: Plan,
  policy: Policy,
  choices: readonly number[],
  withNoise: boolean,
  told: (command: StreamCommand) => StreamCommand = (command) => command,
): Turn[] {
  const turns: Turn[] = [];
  choices.forEach((choice, turn) => {
    const now = turns.at(-1)?.after ?? state;
    const command = commandAt(now, plan, turn, choice, withNoise);
    if (command) turns.push(apply(now, told(command), policy));
  });
  return turns;
}

/** Opens the stream, then lets each number choose the next command. */
export function walk(
  plan: Plan,
  policy: Policy,
  choices: readonly number[],
  withNoise: boolean,
  told: (command: StreamCommand) => StreamCommand = (command) => command,
): Turn[] {
  const planned = apply(ABSENT, told(opening(plan, choices)), policy);
  return [planned, ...walkFrom(planned.after, plan, policy, choices, withNoise, told)];
}

export function lastState(turns: readonly Turn[]): StreamState {
  return turns.at(-1)?.after ?? ABSENT;
}
