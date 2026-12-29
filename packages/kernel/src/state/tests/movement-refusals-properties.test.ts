import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../../policy/policy.ts";
import { choices, plan, policy, policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { type Turn, walk } from "../../testing/walk.ts";
import type { StreamCommand } from "../commands.ts";
import type { StreamEvent } from "../events.ts";
import type { Refusal } from "../refusal.ts";
import type { AnalyzingAtLadderEnd } from "../state.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 1_000, seed: 1 };

const DETAILS_AND_THEIR_LINES: readonly (readonly [detail: string, lines: string])[] = [
  ["src/a.ts:1 is wrong", "src/a.ts:1"],
  ["src/a.ts:1 is wrong\nsrc/b.ts:2 is wrong", "src/a.ts:1 src/b.ts:2"],
  ["src/b.ts:2 is wrong\nsrc/a.ts:1 is wrong\nStart at 14:23:05", "src/a.ts:1 src/b.ts:2"],
  ["1 failed\nStart at 14:23:05", ""],
  ["2 failed\nStart at 14:25:17", ""],
];

const CLASHES_AND_THEIR_FILES: readonly (readonly [paths: readonly string[], files: string])[] = [
  [["src/a.ts"], "src/a.ts"],
  [["src/b.ts", "src/a.ts"], "src/a.ts src/b.ts"],
  [["src/a.ts", "src/b.ts"], "src/a.ts src/b.ts"],
];

const policyWithManyRefusals = policy.map(
  (limits): Policy => ({
    ...limits,
    maxAttemptsPerStep: 5,
    budget: { ...limits.budget, streamUsd: 500 },
    review: { ...limits.review, maxRounds: 4 },
    gates: { ...limits.gates, rerunsOnFailure: limits.gates.rerunsOnFailure % 2 },
  }),
);

function refuseLinesByTurns(command: StreamCommand): StreamCommand {
  if (command.type === "ReportGates" && command.outcome.kind === "failed") {
    const [detail] = DETAILS_AND_THEIR_LINES[command.ask % DETAILS_AND_THEIR_LINES.length] ?? [""];
    const gate = command.ask % 2 === 0 ? "tests" : "types";
    return { ...command, outcome: { ...command.outcome, gate, detail } };
  }
  if (command.type === "ReportIntegration" && command.outcome.kind === "conflict") {
    const [paths] = CLASHES_AND_THEIR_FILES[command.ask % CLASHES_AND_THEIR_FILES.length] ?? [[]];
    return { ...command, outcome: { kind: "conflict", clashing: { count: 2, paths: [...paths] } } };
  }
  return command;
}

type Told = { readonly name: string; readonly isOfWork: boolean };

function refusalToldBy(event: StreamEvent): Told | undefined {
  if (event.type === "RunFailed" || event.type === "RunPastLimit") return { name: "run: ", isOfWork: false };
  if (event.type === "GatesFailed") {
    const lines = DETAILS_AND_THEIR_LINES.find(([detail]) => detail === event.detail)?.[1];
    return { name: `gate ${event.gate}: ${lines}`, isOfWork: true };
  }
  const isAfterFailure = event.type === "StepRetryGranted" || event.type === "AnalystAskedAtLadderEnd";
  if (!isAfterFailure || event.feedback.kind !== "conflict") return undefined;
  const named = event.feedback.clashing?.paths.join(" ");
  const files = CLASHES_AND_THEIR_FILES.find(([paths]) => paths.join(" ") === named)?.[1];
  return { name: `clash: ${files}`, isOfWork: true };
}

const ANSWERS_TAKEN: ReadonlySet<StreamEvent["type"]> = new Set([
  "AnalystSaidGoOn",
  "AnalystSaidReplan",
  "AnalystSaidEnd",
  "AnalystSaidGoOnAtLadderEnd",
  "AnalystSaidStopAtLadderEnd",
]);

type PlacedInLog = Told & { readonly position: number; readonly stretch: number };

function refusalsByStretchOfStep(log: readonly StreamEvent[]) {
  let stepsOfPlan = 0;
  let stretch = 0;
  const refusals = log.flatMap((event, position): PlacedInLog[] => {
    if (event.type === "StreamPlanned") stepsOfPlan = event.plan.length;
    if (event.type === "StreamReplanned") stepsOfPlan = event.step + event.steps.length;
    const isStepOver = event.type === "StepSealed" && event.step + 1 < stepsOfPlan;
    if (event.type === "StreamReplanned" || isStepOver) stretch += 1;
    const refusal = refusalToldBy(event);
    return refusal === undefined ? [] : [{ ...refusal, position, stretch }];
  });
  return { refusals, stretch };
}

function refusalsInLog(log: readonly StreamEvent[]) {
  const since = log.findLastIndex(({ type }) => ANSWERS_TAKEN.has(type));
  const { refusals, stretch } = refusalsByStretchOfStep(log);
  const compared = refusals.map((refusal) => {
    const earlier = refusals.filter(
      (other) => other.stretch === refusal.stretch && other.position < refusal.position,
    );
    const isAgain = earlier.some(({ name }) => name === refusal.name);
    return { ...refusal, place: earlier.length === 0 ? "first" : isAgain ? "again" : "of other lines" };
  });
  const moved = compared.filter(
    ({ position, isOfWork, place }) => position > since && isOfWork && place === "of other lines",
  );
  return {
    moved: moved.map(({ name }) => name),
    standing: compared.filter((refusal) => refusal.stretch === stretch).at(-1)?.name,
    kinds: compared.map(({ name, place }) => `${name.split(/[: ]/)[0]} ${place}`),
  };
}

function nameOfRefusal(refusal: Refusal): string {
  const who = refusal.kind === "gate" ? `gate ${refusal.gate}` : refusal.kind;
  return `${who}: ${refusal.lines.join(" ")}`;
}

const drawnWalks = (
  await fc.sample(fc.tuple(plan, fc.oneof(policy, policyWithManyRefusals), choices), {
    ...SAME_WALKS_EVERY_TIME,
    numRuns: 2_000,
  })
).map(([steps, limits, picks]) => walk(steps, limits, picks, true, refuseLinesByTurns));

function* turnsThatKeepMovement(turns: readonly Turn[]) {
  const log: StreamEvent[] = [];
  for (const { before, events, after } of turns) {
    log.push(...events);
    if (events.length > 0 && "movement" in after) yield { before, events, after, log };
  }
}

const movedIn = (movement: { readonly movedSinceAnyAnalyst: { readonly refusals: readonly Refusal[] } }) =>
  movement.movedSinceAnyAnalyst.refusals.map(nameOfRefusal);

describe("the refusals of a stream, whatever it is told and in whatever order", () => {
  it("are what its log says: which stands, and which were of other lines since the last answer of an analyst", () => {
    const seen = new Set<string>();
    for (const turns of drawnWalks) {
      for (const { after, log } of turnsThatKeepMovement(turns)) {
        const { moved, standing, kinds } = refusalsInLog(log);
        expect(movedIn(after.movement)).toEqual(moved);
        expect(after.movement.refusalsOfStep.map(nameOfRefusal).at(-1)).toEqual(standing);
        for (const kind of kinds) seen.add(kind);
      }
    }
    expect([...seen].sort()).toEqual([
      "clash again",
      "clash first",
      "clash of other lines",
      "gate again",
      "gate first",
      "gate of other lines",
      "run again",
      "run first",
      "run of other lines",
    ]);
  });

  it("never count as moved when the step had an equal one before", () => {
    let repeated = 0;
    for (const turns of drawnWalks) {
      for (const { before, events, after } of turnsThatKeepMovement(turns)) {
        const refusal = events.map(refusalToldBy).find((told) => told !== undefined);
        if (refusal === undefined || !("movement" in before)) continue;
        if (!before.movement.refusalsOfStep.map(nameOfRefusal).includes(refusal.name)) continue;
        repeated += 1;
        expect(movedIn(after.movement)).toEqual(movedIn(before.movement));
      }
    }
    expect(repeated).toBeGreaterThan(0);
  });
});

const WALKS_TO_BE_LET_GO_ON_TWICE = { numRuns: 6_000, seed: 1 };
const walksToLadderEnd = (
  await fc.sample(fc.tuple(plan, policyWithLadderSoonAtItsEnd, choices), WALKS_TO_BE_LET_GO_ON_TWICE)
).map(([steps, limits, picks]) => walk(steps, limits, picks, true, refuseLinesByTurns));

const ANSWERS_AT_LADDER_END: ReadonlySet<StreamEvent["type"]> = new Set([
  "AnalystSaidGoOnAtLadderEnd",
  "AnalystSaidReplan",
  "AnalystSaidStopAtLadderEnd",
]);

function refusalAskedAbout(log: readonly StreamEvent[], step: number): string {
  const { standing = "" } = refusalsInLog(log);
  return standing.endsWith(": ") ? `${standing}at step ${step}` : standing;
}

function whatMovedBefore(log: readonly StreamEvent[], { movement }: Pick<AnalyzingAtLadderEnd, "movement">) {
  const { steps, findings, checks } = movement.movedSinceAnyAnalyst;
  if (steps.length + findings.length + checks.length > 0) return "more than lines";
  return refusalsInLog(log).moved.length > 0 ? "only other lines" : "nothing";
}

function* answersAtLadderEnd(turns: readonly Turn[]) {
  const log: StreamEvent[] = [];
  for (const { before, command, events } of turns) {
    const [first] = events;
    if (before.status === "analyzing" && before.question === "ladder_end" && first !== undefined) {
      const said = command.type === "ReportAnalysis" ? command.outcome.kind : undefined;
      const refusal = refusalAskedAbout(log, before.step);
      yield {
        said,
        became: first.type,
        refusal,
        moved: whatMovedBefore(log, before),
        of: before.failure.kind,
      };
    }
    log.push(...events);
  }
}

function* goOnsSaidAtLadderEnd(turns: readonly Turn[]) {
  let letGoOnAfter: string | undefined;
  for (const { said, became, refusal, moved, of } of answersAtLadderEnd(turns)) {
    if (said === "go_on_anew") yield { became, moved, of, isAgain: letGoOnAfter === refusal };
    if (!ANSWERS_AT_LADDER_END.has(became)) continue;
    letGoOnAfter = became === "AnalystSaidGoOnAtLadderEnd" ? refusal : undefined;
  }
}

describe("a go on at the end of the ladder, whatever was refused and in whatever order", () => {
  const answers = walksToLadderEnd.flatMap((turns) => [...goOnsSaidAtLadderEnd(turns)]);

  it("is never taken when nothing moved, nor twice in a row for the same refusal of the same lines, and is taken otherwise", () => {
    for (const { became, moved, isAgain } of answers) {
      const mayGoOn = moved !== "nothing" && !isAgain;
      expect(became).toBe(mayGoOn ? "AnalystSaidGoOnAtLadderEnd" : "AnalystFailed");
    }
    const afterGatesOfStep = answers.filter(({ of }) => of === "gate_failed");
    const seen = afterGatesOfStep.map(({ moved, isAgain }) => `${moved} moved${isAgain ? ", again" : ""}`);
    expect([...new Set(seen)]).toEqual(
      expect.arrayContaining([
        "nothing moved",
        "only other lines moved",
        "more than lines moved",
        "more than lines moved, again",
      ]),
    );
  });
});
