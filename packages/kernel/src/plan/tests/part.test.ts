import { describe, expect, it } from "vitest";
import { EffectSchema } from "../../effects/effects.ts";
import { evolve } from "../../evolve/evolve.ts";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import { StreamCommandSchema } from "../../state/commands.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { ABSENT, type StreamState } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  approved,
  cancel,
  cancelled,
  changed,
  effectsOfTurn,
  FORECAST_OF_TEST_POLICY,
  gaveUp,
  noVerdict,
  ONE_STEP,
  passed,
  plannedAs,
  ran,
  rejected,
  resume,
  SEALED,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import { apply } from "../../testing/walk.ts";
import { MAX_PARTS_OF_REQUEST, PartOfRequestSchema } from "../part.ts";
import { MAX_ASSUMPTIONS, MAX_EVIDENCE_LINES, MAX_STEPS } from "../plan.ts";

const INTENT = "Sell books.";
const second = PartOfRequestSchema.parse({ original: "sell-books", number: 2, count: 3 });
const assumptions = ["Prices are in cents."];
const evidence = ["The page of books took 9 seconds to open."];
const opening = { type: "PlanStream", intent: INTENT, plan: ONE_STEP } as const;

const ONE_ATTEMPT = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

const HOLDERS = [
  { name: "PlanStream", read: StreamCommandSchema, line: opening },
  {
    name: "StreamPlanned",
    read: StreamEventSchema,
    line: { type: "StreamPlanned", intent: INTENT, plan: ONE_STEP },
  },
  {
    name: "ExecuteRun",
    read: EffectSchema,
    line: {
      kind: "ExecuteRun",
      ask: 1,
      step: 0,
      attempt: 1,
      title: "Add the file",
      instructions: "Write it.",
      intent: INTENT,
      steps: 1,
      route: { runtime: "scripted" },
    },
  },
  {
    name: "ReplanWork",
    read: EffectSchema,
    line: {
      kind: "ReplanWork",
      ask: 3,
      step: 0,
      route: { runtime: "scripted" },
      intent: INTENT,
      plan: ONE_STEP,
      feedback: { kind: "run_failed", why: "it does not build" },
    },
  },
  {
    name: "ReviewChange",
    read: EffectSchema,
    line: {
      kind: "ReviewChange",
      ask: 5,
      head: SEALED,
      round: 1,
      tier: "T2",
      route: { runtime: "scripted" },
      intent: INTENT,
      steps: [{ title: "Add the file", instructions: "Write it." }],
      assumptions: [],
    },
  },
] as const;

const OPENINGS = HOLDERS.slice(0, 2);

function openSecondPart(limits: Policy = TEST_POLICY): StreamState {
  return apply(ABSENT, { ...opening, part: second }, limits).after;
}

const carriedOut = [start, ran, passed, sealed];

function effectAfter(kind: "ReviewChange" | "ExecuteRun", state: StreamState, ...commands: object[]) {
  const effect = effectsOfTurn(told(TEST_POLICY, state, ...commands)).find((asked) => asked.kind === kind);
  if (effect === undefined) throw new Error(`The stream asked for no ${kind}.`);
  expect(EffectSchema.parse(effect)).toEqual(effect);
  return effect;
}

describe("the part of a request that a stream is opened for", () => {
  it.each(HOLDERS)("is read back from $name as written, and is absent when nothing was written", (holder) => {
    const written = { ...holder.line, part: { original: "sell-books", number: 2, count: 3 } };
    expect(holder.read.parse(written)).toStrictEqual(written);
    expect(holder.read.parse(holder.line)).toStrictEqual(holder.line);
  });

  it.each(HOLDERS)("is numbered from one up to how many parts there are, or $name is refused", (holder) => {
    const isRead = (number: unknown, count: unknown) =>
      holder.read.safeParse({ ...holder.line, part: { original: "sell-books", number, count } }).success;
    expect(isRead(1, 3)).toBe(true);
    expect(isRead(3, 3)).toBe(true);
    expect(isRead(4, 3)).toBe(false);
    expect(isRead(0, 3)).toBe(false);
    expect(isRead(1.5, 3)).toBe(false);
    expect(isRead("1", 3)).toBe(false);
    expect(isRead(undefined, 3)).toBe(false);
  });

  it.each(HOLDERS)("is one of two parts at least, or $name is refused", (holder) => {
    const isRead = (count: unknown) =>
      holder.read.safeParse({ ...holder.line, part: { original: "sell-books", number: 1, count } }).success;
    expect(isRead(2)).toBe(true);
    expect(isRead(1)).toBe(false);
    expect(isRead(2.5)).toBe(false);
    expect(isRead(undefined)).toBe(false);
  });

  it("is refused with the reason when it is numbered above how many there are", () => {
    const read = PartOfRequestSchema.safeParse({ original: "sell-books", number: 4, count: 3 });
    expect(read.error?.issues.map(({ message }) => message)).toStrictEqual([
      "a part is numbered above how many there are",
    ]);
  });

  it("may be as many as the steps of the longest plan", () => {
    expect(MAX_PARTS_OF_REQUEST).toBe(MAX_STEPS);
    const isRead = (count: number) =>
      PartOfRequestSchema.safeParse({ original: "sell-books", number: 1, count }).success;
    expect(isRead(20)).toBe(true);
    expect(isRead(21)).toBe(false);
  });

  it("names the original as a stream is named", () => {
    const isRead = (original: unknown) =>
      PartOfRequestSchema.safeParse({ original, number: 1, count: 2 }).success;
    expect(isRead("sell-books")).toBe(true);
    for (const wrong of ["", "sell books", "s".repeat(65), undefined]) expect(isRead(wrong)).toBe(false);
  });
});

describe("a stream opened with its steps as a part", () => {
  it("says in its first event which part it is, what was assumed and what the request rests on", () => {
    const { events } = apply(ABSENT, { ...opening, assumptions, evidence, part: second }, TEST_POLICY);
    expect(events).toStrictEqual([
      {
        type: "StreamPlanned",
        intent: INTENT,
        plan: ONE_STEP,
        assumptions,
        evidence,
        part: { original: "sell-books", number: 2, count: 3 },
        forecast: FORECAST_OF_TEST_POLICY,
      },
    ]);
    expect(StreamEventSchema.parse(events[0])).toStrictEqual(events[0]);
  });

  it("says none of the three when the opening says none, and its state and its effects name no part", () => {
    for (const unnamed of [{}, { assumptions: undefined, evidence: undefined, part: undefined }]) {
      const opened = apply(ABSENT, { ...opening, ...unnamed }, TEST_POLICY);
      expect(opened.events).toStrictEqual([
        { type: "StreamPlanned", intent: INTENT, plan: ONE_STEP, forecast: FORECAST_OF_TEST_POLICY },
      ]);
      expect(opened.after).not.toHaveProperty("part");
      expect(effectAfter("ExecuteRun", opened.after, start)).not.toHaveProperty("part");
      const review = effectAfter("ReviewChange", opened.after, ...carriedOut, changed());
      expect(review).not.toHaveProperty("part");
    }
  });

  it.each(OPENINGS)("holds in $name no more assumptions and no more facts than a request may", (holder) => {
    const isRead = (field: string, lines: string[]) =>
      holder.read.safeParse({ ...holder.line, [field]: lines }).success;
    const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index}`);
    expect(isRead("assumptions", [])).toBe(true);
    expect(isRead("assumptions", lines(MAX_ASSUMPTIONS))).toBe(true);
    expect(isRead("assumptions", lines(MAX_ASSUMPTIONS + 1))).toBe(false);
    expect(isRead("evidence", [])).toBe(false);
    expect(isRead("evidence", lines(MAX_EVIDENCE_LINES))).toBe(true);
    expect(isRead("evidence", lines(MAX_EVIDENCE_LINES + 1))).toBe(false);
  });

  it("has the assumptions it brought told to its reviewer", () => {
    const opened = apply(ABSENT, { ...opening, assumptions, part: second }, TEST_POLICY).after;
    const review = effectAfter("ReviewChange", opened, ...carriedOut, changed());
    expect(review).toMatchObject({ assumptions, part: second });
  });
});

describe("the runs and the reviews of a part", () => {
  it("are told which part it is the first time", () => {
    expect(effectAfter("ExecuteRun", openSecondPart(), start)).toMatchObject({ part: second });
    const review = effectAfter("ReviewChange", openSecondPart(), ...carriedOut, changed());
    expect(review).toMatchObject({ round: 1, part: second });
  });

  it("are told it after a run that failed", () => {
    const failed = told(TEST_POLICY, openSecondPart(), start, gaveUp).after;
    expect(effectAfter("ExecuteRun", failed, start)).toMatchObject({ attempt: 2, part: second });
    expect(effectAfter("ReviewChange", failed, ...carriedOut, changed())).toMatchObject({ part: second });
  });

  it("are told it after a review that gave no verdict, and after one that sent the change back", () => {
    const reviewing = told(TEST_POLICY, openSecondPart(), ...carriedOut, changed()).after;
    expect(effectAfter("ReviewChange", reviewing, noVerdict)).toMatchObject({ part: second });
    const sentBack = told(TEST_POLICY, reviewing, rejected).after;
    expect(effectAfter("ExecuteRun", sentBack, start)).toMatchObject({ part: second });
    const again = effectAfter("ReviewChange", sentBack, ...carriedOut, changed());
    expect(again).toMatchObject({ round: 2, part: second });
  });

  it("are told it after a new plan of what is left", () => {
    const replanning = told(ONE_ATTEMPT, openSecondPart(ONE_ATTEMPT), start, gaveUp).after;
    expect(replanning).toMatchObject({ status: "replanning", part: second });
    const planned = told(ONE_ATTEMPT, replanning, plannedAs(TWO_STEPS)).after;
    expect(planned).toMatchObject({ status: "ready", replans: 1, part: second });
    expect(effectAfter("ExecuteRun", planned, start)).toMatchObject({ steps: 2, part: second });
    const review = effectAfter("ReviewChange", planned, ...carriedOut, ...carriedOut, changed());
    expect(review).toMatchObject({ steps: TWO_STEPS, part: second });
  });

  it("are told it after the stream was parked and taken up again", () => {
    const running = told(TEST_POLICY, openSecondPart(), start).after;
    expect(told(TEST_POLICY, running, cancel).after).toMatchObject({ status: "stopping", part: second });
    const parked = cancelled(TEST_POLICY, running);
    expect(parked).toMatchObject({ status: "parked", part: second });
    const resumed = told(TEST_POLICY, parked, resume).after;
    expect(resumed).toMatchObject({ status: "ready", part: second });
    expect(effectAfter("ExecuteRun", resumed, start)).toMatchObject({ part: second });
    expect(effectAfter("ReviewChange", resumed, ...carriedOut, changed())).toMatchObject({ part: second });
  });

  it("are told it when the stream was parked at its review and taken up again there", () => {
    const reviewing = told(TEST_POLICY, openSecondPart(), ...carriedOut, changed()).after;
    const parked = cancelled(TEST_POLICY, reviewing);
    expect(parked).toMatchObject({ status: "parked", part: second });
    expect(effectAfter("ReviewChange", parked, resume)).toMatchObject({ part: second });
  });
});

describe("the state of a part", () => {
  it("still says which part it is once its change is in the trunk", () => {
    const entered = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: SEALED } };
    const merged = told(TEST_POLICY, openSecondPart(), ...carriedOut, changed(), approved, entered).after;
    expect(merged).toMatchObject({ status: "merged", part: second });
  });

  it("still says it, beside where the record of its change is, and when its log cannot follow", () => {
    const record = { address: "https://forge.test/shop/pull/7", number: 7 };
    const towardsTheTrunk = told(TEST_POLICY, openSecondPart(), ...carriedOut, changed(), approved).after;
    const recorded = told(TEST_POLICY, towardsTheTrunk, { type: "RecordChange", record }).after;
    expect(recorded).toMatchObject({ status: "integrating", record, part: second });
    const broken = evolve(recorded, { type: "StreamPlanned", intent: INTENT, plan: ONE_STEP });
    expect(broken).toMatchObject({ status: "inconsistent", record, part: second });
  });
});
