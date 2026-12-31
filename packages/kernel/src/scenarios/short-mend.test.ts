import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { NO_USAGE } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import { NO_REPLAN_POLICY, TEST_POLICY } from "../testing/arbitraries.ts";
import { awaitingBothRounds, toldBy } from "../testing/both-rounds.ts";
import {
  approved,
  cancel,
  checkingWholeChange,
  gatesNext,
  gaveUp,
  ONE_STEP,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  planned,
  ran,
  rebasedAs,
  refusedAtOnceBy,
  resume,
  reviewing,
  SEALED,
  saidGoOnAnew,
  sealed,
  start,
  stoppedRun,
  tellUpToEntryGates,
  told,
} from "../testing/telling.ts";
import { commitNumber } from "../testing/walk.ts";

const REBASED = commitNumber(9);
const REFUSAL = { gate: "mutation", detail: "1 went unnoticed." };
const linesOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    path: "src/price.ts",
    line: index + 1,
    wrong: "`round();` left out",
  }));
const refusedWith = (unnoticedChanges?: object) => ({
  type: "ReportGates",
  ask: 0,
  outcome: {
    kind: "failed",
    ...REFUSAL,
    certain: true,
    ...(unnoticedChanges === undefined ? {} : { unnoticedChanges }),
  },
});
const refusedOver = (count: number) => refusedWith({ kind: "lines", lines: linesOf(count) });

const allowing = (shortMendLines: number, limits: Policy = TEST_POLICY) =>
  PolicySchema.parse({ ...limits, gates: { ...limits.gates, shortMendLines } });

const checkingAfterRebase = (limits: Policy) =>
  told(limits, reviewing(limits), approved, rebasedAs(REBASED), passedHere).after;

const ROUNDS = [
  { purpose: "change", judged: checkingWholeChange, commit: SEALED },
  { purpose: "integration", judged: checkingAfterRebase, commit: REBASED },
] as const;

const openMendOf = (state: StreamState): unknown => {
  if (state.status === "parked" || state.status === "stopping") return openMendOf(state.at);
  return "openMend" in state ? state.openMend : "no progress";
};

const fold = (state: StreamState, ...events: object[]) =>
  events.map((event): StreamEvent => StreamEventSchema.parse(event)).reduce(evolve, state);

const OPEN = { commit: SEALED, lines: linesOf(2) };
const inShortMend = (limits: Policy = TEST_POLICY) =>
  told(limits, checkingWholeChange(limits), refusedOver(2)).after;

describe.each(ROUNDS)("a refusal of the whole change, of the round for the $purpose", (round) => {
  const { purpose, judged, commit } = round;
  const eventsBetweenRefusalAndLadder = (limits: Policy, refusal: object) => {
    const { events } = told(limits, judged(limits), refusal);
    const asBefore = told(limits, judged(limits), refusedWith()).events;
    expect(events[0]).toMatchObject({ type: "GatesFailed", purpose });
    expect(asBefore.map(({ type }) => type)).toEqual(["GatesFailed", "StepRetryGranted"]);
    expect(events.at(-1)).toStrictEqual(asBefore.at(-1));
    return events.slice(1, -1);
  };

  it.each([
    { count: 1, limit: 1 },
    { count: 4, limit: 5 },
    { count: 5, limit: 5 },
    { count: 20, limit: 20 },
  ])("opens a short mend of its $count lines when the policy allows $limit", ({ count, limit }) => {
    const between = eventsBetweenRefusalAndLadder(allowing(limit), refusedOver(count));
    expect(between).toStrictEqual([{ type: "ShortMendOpened", commit, lines: linesOf(count) }]);
  });

  it.each([
    ["more lines than the policy allows", 5, { kind: "lines", lines: linesOf(6) }, { count: 6, limit: 5 }],
    ["two lines when it allows one", 1, { kind: "lines", lines: linesOf(2) }, { count: 2, limit: 1 }],
    ["more lines than the log holds", 20, { kind: "too_many_lines", count: 21 }, { count: 21, limit: 20 }],
  ])("goes the whole way over %s, and says both numbers", (_what, limit, unnoticed, numbers) => {
    expect(eventsBetweenRefusalAndLadder(allowing(limit), refusedWith(unnoticed))).toStrictEqual([
      { type: "MendWent", way: { kind: "whole", why: { kind: "too_many_lines", ...numbers } } },
    ]);
  });

  it.each(["not_alone", "unreadable"])("goes the whole way when its lines are %s", (kind) => {
    expect(eventsBetweenRefusalAndLadder(allowing(5), refusedWith({ kind }))).toStrictEqual([
      { type: "MendWent", way: { kind: "whole", why: { kind } } },
    ]);
  });

  it.each([
    { kind: "lines", lines: linesOf(1) },
    { kind: "too_many_lines", count: 21 },
    { kind: "not_alone" },
    { kind: "unreadable" },
  ])("goes the whole way, whatever it says, when the policy turns the short way off: $kind", (unnoticed) => {
    expect(eventsBetweenRefusalAndLadder(allowing(0), refusedWith(unnoticed))).toStrictEqual([
      { type: "MendWent", way: { kind: "whole", why: { kind: "turned_off" } } },
    ]);
  });

  it("says nothing of a mend when it does not tell the unnoticed changes, also when the short way is off", () => {
    expect(eventsBetweenRefusalAndLadder(allowing(0), refusedWith())).toEqual([]);
  });

  it("opens nothing before it counts", () => {
    const { outcome, ...report } = refusedOver(1);
    const doubted = { ...report, outcome: { ...outcome, certain: false } };
    const once = told(TEST_POLICY, judged(TEST_POLICY), doubted);
    expect(once.events.map(({ type }) => type)).toEqual(["GatesAskedAgain"]);
    expect(openMendOf(once.after)).toBeUndefined();
  });
});

describe("a refusal that is not of the round of the whole change", () => {
  it.each([
    ["a step", told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran, passedHere).after],
    ["the entry", tellUpToEntryGates()],
  ])("opens no mend and says nothing of one: %s", (_what, judged) => {
    for (const refusal of [refusedOver(1), refusedWith({ kind: "unreadable" })]) {
      const { events, after } = told(TEST_POLICY, judged, refusal);
      expect(events.map(({ type }) => type)).toEqual(["GatesFailed", "StepRetryGranted"]);
      expect(openMendOf(after)).toBeUndefined();
    }
  });

  it("opens one all the same when the last gates are awaited beside the checks that refuse", () => {
    const both = awaitingBothRounds();
    const { events, after } = toldBy("checks", TEST_POLICY, both, refusedOver(1));
    expect(events[1]).toStrictEqual({ type: "ShortMendOpened", commit: both.head, lines: linesOf(1) });
    expect(openMendOf(after)).toStrictEqual({ commit: both.head, lines: linesOf(1) });
    const ofLastGates = toldBy("unheld gates", TEST_POLICY, both, refusedOver(1)).events;
    expect(ofLastGates.map(({ type }) => type)).toEqual(["GatesFailed", "StepRetryGranted"]);
  });
});

describe("an open mend", () => {
  const rescue = { runtime: "claude", model: "strongest" };
  const withRescue = PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, rescue } });
  const once = PolicySchema.parse({ ...NO_REPLAN_POLICY, maxAttemptsPerStep: 1 });

  it.each([
    ["the retry that the refusal gives", TEST_POLICY, [], "ready"],
    ["a run under way", TEST_POLICY, [start], "running"],
    ["a run that did its work", TEST_POLICY, [start, ran], "verifying"],
    ["a refusal of the gates of the step", withRescue, [start, ran, refusedAtOnceBy("types")], "ready"],
    ["a rescue", withRescue, [start, gaveUp, start], "running"],
    ["a cancel and its last word", TEST_POLICY, [start, cancel, stoppedRun], "parked"],
    ["a park and a resume", TEST_POLICY, [start, cancel, stoppedRun, resume, start, ran], "verifying"],
    ["the question to an analyst", once, [], "analyzing"],
    ["an analyst that says go on", once, [saidGoOnAnew, start, ran], "verifying"],
  ])("is kept through %s", (_what, limits, commands, status) => {
    const { after } = told(limits, inShortMend(limits), ...commands);
    expect(after.status).toBe(status);
    expect(openMendOf(after)).toStrictEqual(OPEN);
  });

  it("is kept until a new plan replaces the work", () => {
    const feedback = { kind: "change_refused", ...REFUSAL };
    const analyzing = inShortMend(once);
    const replanning = fold(analyzing, { type: "ReplanningStarted", step: 0, feedback, route: rescue });
    expect(replanning.status).toBe("replanning");
    expect(openMendOf(replanning)).toStrictEqual(OPEN);
    const steps = { steps: ONE_STEP, assumptions: [], usage: NO_USAGE };
    const again = fold(replanning, { type: "StreamReplanned", step: 0, ...steps });
    expect(again.status).toBe("ready");
    expect(openMendOf(again)).toBeUndefined();
  });

  it.each([
    ["with no round at the remote", passed, "sealing"],
    ["with the checks at the remote next", passedHere, "verifying"],
  ])(
    "is closed once the gates of this machine pass, %s, also when nobody says how it went",
    (_what, pass, status) => {
      const { events, after } = told(TEST_POLICY, inShortMend(), start, ran, pass);
      expect(events).toHaveLength(1);
      expect(after.status).toBe(status);
      expect(openMendOf(after)).toBeUndefined();
    },
  );

  it("gives its place to the one of the next refusal of the whole change", () => {
    const again = told(TEST_POLICY, inShortMend(), start, ran, passed, { ...sealed, checksNext: true }).after;
    expect(again.status).toBe("checking");
    const next = told(TEST_POLICY, again, refusedOver(3)).after;
    expect(openMendOf(next)).toStrictEqual({ commit: SEALED, lines: linesOf(3) });
  });
});

const whole = (kind: string) => ({ kind: "whole", why: { kind } });
const WHY_TRIED_MEND_WENT_WHOLE = ["not_only_tests", "loosens_test", "still_unnoticed", "could_not_be_tried"];
const passedSaying = (mendWent: object) => ({ ...passed, outcome: { ...passed.outcome, mendWent } });

describe("the report that the gates of this machine passed on a mend", () => {
  const mended = told(TEST_POLICY, inShortMend(), start, ran).after;

  it.each([{ kind: "short" }, ...WHY_TRIED_MEND_WENT_WHOLE.map(whole)])(
    "says how it went before the pass, which is as without it: %o",
    (way) => {
      const { events, after } = told(TEST_POLICY, mended, passedSaying(way));
      expect(events).toStrictEqual([
        { type: "MendWent", way },
        { type: "GatesPassed", purpose: "step" },
      ]);
      expect(after).toStrictEqual(told(TEST_POLICY, mended, passed).after);
    },
  );

  it.each(WHY_TRIED_MEND_WENT_WHOLE.map(whole))(
    "says that it went the whole way before the checks at the remote are awaited: %o",
    (way) => {
      const { events, after } = told(TEST_POLICY, mended, { ...passedHere, mendWent: way });
      expect(events).toStrictEqual([
        { type: "MendWent", way },
        { type: "ChecksAwaited", purpose: "step" },
      ]);
      expect(after).toStrictEqual(told(TEST_POLICY, mended, passedHere).after);
    },
  );

  it("counts for nothing where no mend is open", () => {
    const verifying = told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran).after;
    const way = whole("still_unnoticed");
    const typesAfter = (state: StreamState, report: object) =>
      told(TEST_POLICY, state, report).events.map(({ type }) => type);
    expect(typesAfter(verifying, passedSaying({ kind: "short" }))).toEqual(["GatesPassed"]);
    expect(typesAfter(verifying, { ...passedHere, mendWent: way })).toEqual(["ChecksAwaited"]);
    const askedRemote = told(TEST_POLICY, mended, { ...passedHere, mendWent: way }).after;
    expect(typesAfter(askedRemote, passedSaying({ kind: "short" }))).toEqual(["GatesPassed"]);
    const rebased = told(TEST_POLICY, reviewing(), approved, rebasedAs(REBASED)).after;
    expect(typesAfter(rebased, { ...passedHereWithEntryGatesNext, mendWent: way })).toEqual([
      "ChecksAwaited",
      "EntryGatesAwaited",
    ]);
  });
});

describe("a log whose stream goes back to its gates with a mend open", () => {
  const askedAgain = fold(
    checkingAfterRebase(TEST_POLICY),
    { type: "GatesFailed", purpose: "integration", ...REFUSAL },
    { type: "ShortMendOpened", commit: REBASED, lines: linesOf(2) },
    { type: "StreamParked", reason: "broken_after_rebase", detail: "The gate refused it." },
    { type: "StreamResumed" },
  );

  it("keeps the mend until the next event that ends it", () => {
    expect(askedAgain.status).toBe("reverifying");
    expect(openMendOf(askedAgain)).toStrictEqual({ commit: REBASED, lines: linesOf(2) });
    for (const event of [
      { type: "GatesFailed", purpose: "integration", ...REFUSAL },
      { type: "GatesPassed", purpose: "integration" },
      { type: "ChecksAwaited", purpose: "integration" },
      { type: "MendWent", way: { kind: "short" } },
    ]) {
      const after = fold(askedAgain, event);
      expect(after.status).not.toBe("inconsistent");
      expect(openMendOf(after), event.type).toBeUndefined();
    }
  });

  it("makes no sense when it opens a mend, or says how one went, where no gates had judged", () => {
    const opened = { type: "ShortMendOpened", commit: SEALED, lines: linesOf(1) };
    const went = { type: "MendWent", way: { kind: "short" } };
    const verifying = told(TEST_POLICY, inShortMend(), start, ran).after;
    const lastGates = told(TEST_POLICY, reviewing(), approved, gatesNext).after;
    for (const state of [planned(), lastGates, verifying]) {
      expect(fold(state, opened)).toMatchObject({ status: "inconsistent", event: "ShortMendOpened" });
    }
    for (const state of [planned(), lastGates]) {
      expect(fold(state, went)).toMatchObject({ status: "inconsistent", event: "MendWent" });
    }
  });
});
