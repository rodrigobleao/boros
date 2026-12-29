import { describe, expect, it } from "vitest";
import type { Plan } from "../../plan/plan.ts";
import { NOTHING_MOVED, policyWithForecastOfOneDollar } from "../../testing/past-forecast.ts";
import {
  approved,
  cancelled,
  changed,
  clashed,
  gaveUp,
  ONE_STEP,
  outOfReach,
  passed,
  passedHere,
  pastLimit,
  planned,
  plannedAs,
  ran,
  rebasedAs,
  refusedByGate,
  resume,
  saidEnd,
  saidGoOn,
  saidReplan,
  sealed,
  sealedWithChecksNext,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import type { StreamState } from "../state.ts";

const LIMITS = policyWithForecastOfOneDollar({
  maxAttemptsPerStep: 5,
  replan: { times: 1 },
  review: { fromTier: "T0", maxRounds: 4 },
});

const refusedOn = (detail: string, gate = "tests") => ({
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "failed", gate, detail, certain: true },
});
const roundRefusedOn = (detail: string, gate?: string) => [start, ran, refusedOn(detail, gate)];
const clashedIn = (...paths: string[]) => ({
  ...clashed,
  outcome: { kind: "conflict", clashing: { count: paths.length, paths } },
});
const toTheTrunk = [start, ran, passed, sealed, changed(), approved];
const roundClashedIn = (...paths: string[]) => [...toTheTrunk, clashedIn(...paths)];

const A = "src/a.ts:1 is wrong";
const B = "src/b.ts:2 is wrong";

function readMovement(state: StreamState) {
  const at = state.status === "parked" ? state.at : state;
  if (!("movement" in at)) throw new Error(`A stream that is ${state.status} holds nothing that moved.`);
  return at.movement;
}

const linesMovedIn = (state: StreamState) =>
  readMovement(state).movedSinceAnyAnalyst.refusals.map(({ lines }) => lines.join(" "));

const afterTelling = (plan: Plan, ...commands: object[]) =>
  told(LIMITS, planned(LIMITS, plan), ...commands).after;

describe("the refusals that count as moved", () => {
  it.each([
    ["none after the first", roundRefusedOn(A), []],
    ["none on the same lines", [...roundRefusedOn(A), ...roundRefusedOn(A)], []],
    [
      "none on the same lines in another order",
      [...roundRefusedOn(`${A}\n${B}`), ...roundRefusedOn(`${B}\n${A}`)],
      [],
    ],
    ["one on other lines", [...roundRefusedOn(A), ...roundRefusedOn(B)], ["src/b.ts:2"]],
    ["one on fewer lines", [...roundRefusedOn(`${A}\n${B}`), ...roundRefusedOn(A)], ["src/a.ts:1"]],
    [
      "none for the return to lines refused before",
      [...roundRefusedOn(A), ...roundRefusedOn(B), ...roundRefusedOn(A)],
      ["src/b.ts:2"],
    ],
    ["none when no line is named again", [...roundRefusedOn("1 failed"), ...roundRefusedOn("2 failed")], []],
    [
      "one of another gate on the same lines",
      [...roundRefusedOn(A), ...roundRefusedOn(A, "types")],
      ["src/a.ts:1"],
    ],
    ["none of a run that gave up", [...roundRefusedOn(A), start, gaveUp], []],
    ["none of a run that passed its limit", [...roundRefusedOn(A), start, pastLimit(100)], []],
    ["one of a gate after a run that gave up", [start, gaveUp, ...roundRefusedOn(A)], ["src/a.ts:1"]],
    [
      "one of a gate after a run that passed its limit",
      [start, pastLimit(100), ...roundRefusedOn(A)],
      ["src/a.ts:1"],
    ],
    [
      "none that did not count, as the gates were asked again",
      [...roundRefusedOn(A), start, ran, refusedByGate],
      [],
    ],
    ["none on the same files of a clash", [...roundClashedIn("src/a.ts"), ...roundClashedIn("src/a.ts")], []],
    [
      "one on other files of a clash",
      [...roundClashedIn("src/a.ts"), ...roundClashedIn("src/b.ts")],
      ["src/b.ts"],
    ],
    [
      "one of a clash after a refusal of a gate",
      [...roundRefusedOn(A), ...roundClashedIn("src/a.ts")],
      ["src/a.ts"],
    ],
    [
      "one of the whole change at the remote",
      [...roundRefusedOn(A), start, ran, passed, sealedWithChecksNext, refusedOn(B, "mutation")],
      ["src/b.ts:2"],
    ],
    [
      "one on top of the trunk",
      [...roundRefusedOn(A), ...toTheTrunk, rebasedAs("b".repeat(40)), passedHere, refusedOn(B)],
      ["src/b.ts:2"],
    ],
  ])("are %s", (_what, commands, expected) => {
    const { after } = told(LIMITS, planned(LIMITS, ONE_STEP), ...commands);
    expect(linesMovedIn(after)).toEqual(expected);
  });

  it("hold none of a gate after a run whose only work left was out of its reach, which refuses nothing", () => {
    const limits = { ...LIMITS, replan: { times: 0 } };
    const parked = told(limits, planned(limits, ONE_STEP), start, outOfReach).after;
    expect(parked).toMatchObject({ status: "parked", reason: "out_of_reach" });
    const { after } = told(limits, parked, resume, ...roundRefusedOn(A));
    expect(linesMovedIn(after)).toEqual([]);
    expect(readMovement(after).refusalsOfStep).toHaveLength(1);
  });

  it("are compared with those of the step the work is at, and stay told once it is sealed", () => {
    const sealedAfterTwo = [...roundRefusedOn(A), ...roundRefusedOn(B), start, ran, passed, sealed];
    const atNext = afterTelling(TWO_STEPS, ...sealedAfterTwo);
    expect(readMovement(atNext).refusalsOfStep).toEqual([]);
    expect(linesMovedIn(atNext)).toEqual(["src/b.ts:2"]);
    const refused = told(LIMITS, atNext, ...roundRefusedOn("src/c.ts:3")).after;
    expect(linesMovedIn(refused)).toEqual(["src/b.ts:2"]);
    expect(linesMovedIn(told(LIMITS, refused, ...roundRefusedOn(A)).after)).toEqual([
      "src/b.ts:2",
      "src/a.ts:1",
    ]);
  });

  it("are compared with those before its seal when the last step is repaired", () => {
    const sentBack = [...roundRefusedOn(A), ...roundClashedIn("src/a.ts"), ...roundRefusedOn(A)];
    expect(linesMovedIn(afterTelling(ONE_STEP, ...sentBack))).toEqual(["src/a.ts"]);
  });

  it("are compared with none from before a new plan of what is left", () => {
    const newStep = [{ title: "Add it elsewhere", instructions: "Write it there." }];
    const twoRefusals = [...roundRefusedOn(A), ...roundRefusedOn(B)];
    const replanned = afterTelling(ONE_STEP, ...twoRefusals, start, outOfReach, plannedAs(newStep));
    expect(readMovement(replanned)).toMatchObject({ refusalsOfStep: [] });
    expect(linesMovedIn(told(LIMITS, replanned, ...roundRefusedOn("src/c.ts:3")).after)).toEqual([
      "src/b.ts:2",
    ]);
  });

  it("are compared with those from before its park once a stream is taken up again", () => {
    const parked = cancelled(LIMITS, afterTelling(ONE_STEP, ...roundRefusedOn(A), start));
    const again = told(LIMITS, parked, resume).after;
    expect(linesMovedIn(told(LIMITS, again, ...roundRefusedOn(A)).after)).toEqual([]);
    expect(linesMovedIn(told(LIMITS, again, ...roundRefusedOn(B)).after)).toEqual(["src/b.ts:2"]);
  });
});

describe("the refusal that stands against the work", () => {
  it.each([
    ["none before the first", [], undefined],
    [
      "the last of a gate",
      [...roundRefusedOn(A), ...roundRefusedOn(B)],
      { kind: "gate", gate: "tests", step: 0, lines: ["src/b.ts:2"] },
    ],
    [
      "one that returns to lines refused before",
      [...roundRefusedOn(A), ...roundRefusedOn(B), ...roundRefusedOn(A)],
      { kind: "gate", gate: "tests", step: 0, lines: ["src/a.ts:1"] },
    ],
    [
      "the run that gave up after a gate",
      [...roundRefusedOn(A), start, gaveUp],
      { kind: "run", step: 0, lines: [] },
    ],
    [
      "the run that passed its limit after a gate",
      [...roundRefusedOn(A), start, pastLimit(100)],
      { kind: "run", step: 0, lines: [] },
    ],
    [
      "the clash that sent the work back",
      roundClashedIn("src/b.ts", "src/a.ts"),
      { kind: "clash", step: 0, lines: ["src/a.ts", "src/b.ts"] },
    ],
  ])("is %s", (_what, commands, expected) => {
    const { after } = told(LIMITS, planned(LIMITS, ONE_STEP), ...commands);
    expect(readMovement(after).refusalsOfStep.at(-1)).toEqual(expected);
  });
});

describe("the account since the last answer of an analyst", () => {
  const refusedTwice = [
    ...roundRefusedOn(A),
    start,
    { ...ran, usage: { ...ran.usage, costMicroUsd: 2_100_000 } },
    refusedOn(B),
  ];
  const asked = afterTelling(TWO_STEPS, start, ran, passed, sealed, ...refusedTwice, start);

  it("tells the steps, the findings, the checks and the refusals", () => {
    const steps = [{ step: 0, title: "Add the file" }];
    expect(asked.status).toBe("analyzing");
    expect(readMovement(asked)).toMatchObject({
      moved: { steps, findings: [], checks: [] },
      movedSinceAnyAnalyst: {
        steps,
        findings: [],
        checks: [],
        refusals: [{ kind: "gate", gate: "tests", step: 1, lines: ["src/b.ts:2"] }],
      },
    });
    expect(readMovement(asked).moved).not.toHaveProperty("refusals");
  });

  it.each([
    ["go on", saidGoOn(9_000_000)],
    ["plan the rest again", saidReplan],
    ["end", saidEnd],
  ])("starts over at the answer to %s, and the refusals of the step are still known", (_answer, answer) => {
    const { after } = told(LIMITS, asked, answer);
    expect(readMovement(after)).toMatchObject({
      moved: NOTHING_MOVED,
      movedSinceAnyAnalyst: { ...NOTHING_MOVED, refusals: [] },
      refusalsOfStep: [{ lines: ["src/a.ts:1"] }, { lines: ["src/b.ts:2"] }],
    });
  });

  it("counts from there: not the lines refused before the answer, and others that are new", () => {
    const goneOn = told(LIMITS, asked, saidGoOn(9_000_000)).after;
    expect(linesMovedIn(told(LIMITS, goneOn, ...roundRefusedOn(A)).after)).toEqual([]);
    expect(linesMovedIn(told(LIMITS, goneOn, ...roundRefusedOn("src/c.ts:3")).after)).toEqual(["src/c.ts:3"]);
  });
});
