import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import { PolicySchema } from "../../policy/policy.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  refusedAtOnce,
  roundKeptBy,
  stoppedOutside,
  verifyingFirstStep,
  WHY_STOPPED_OUTSIDE,
} from "../../testing/refused-work.ts";
import {
  approved,
  cancel,
  checkingWholeChange,
  diagnosed,
  letIn,
  NAMED_CHANGES,
  passed,
  passedHere,
  pastLimit,
  planned,
  plannedAs,
  ran,
  rebasedAs,
  refusedByGate,
  reviewing,
  SEALED,
  sealed,
  start,
  TWO_STEPS,
  tellUpToEntryGates,
  told,
} from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";
import { StreamEventSchema } from "../events.ts";

const REBASED = commitNumber(9);
const FIRST_TRY = {
  gate: "tests",
  attempt: 1,
  rescued: false,
  contender: undefined,
  diagnosis: undefined,
  replans: 0,
  passedTimeLimit: false,
  letIn: undefined,
  openMend: undefined,
};

const onTopOfTrunk = () => told(TEST_POLICY, reviewing(), approved, rebasedAs(REBASED)).after;

const ROUNDS = [
  {
    of: "a step, by the gates of this machine",
    judged: verifyingFirstStep(),
    round: { ...FIRST_TRY, purpose: "step", refusedBy: "gates", reviewRound: 0 },
    judgedBy: "gates",
  },
  {
    of: "a step, by the checks at the remote",
    judged: told(TEST_POLICY, verifyingFirstStep(), passedHere).after,
    round: { ...FIRST_TRY, purpose: "step", refusedBy: "checks", reviewRound: 0 },
    judgedBy: "checks",
  },
  {
    of: "the whole change",
    judged: checkingWholeChange(),
    round: {
      ...FIRST_TRY,
      purpose: "change",
      refusedBy: "checks",
      head: SEALED,
      oncePassed: "assessment",
      reviewRound: 0,
    },
    judgedBy: "checks",
  },
  {
    of: "a change on top of the trunk, by the gates of this machine",
    judged: onTopOfTrunk(),
    round: { ...FIRST_TRY, purpose: "integration", refusedBy: "gates", head: REBASED, reviewRound: 1 },
    judgedBy: "gates",
  },
  {
    of: "a change on top of the trunk, by the checks at the remote",
    judged: told(TEST_POLICY, onTopOfTrunk(), passedHere).after,
    round: { ...FIRST_TRY, purpose: "integration", refusedBy: "checks", head: REBASED, reviewRound: 1 },
    judgedBy: "checks",
  },
  {
    of: "a change before it enters the trunk",
    judged: tellUpToEntryGates(),
    round: { ...FIRST_TRY, purpose: "entry", refusedBy: "entry", head: SEALED, reviewRound: 1 },
    judgedBy: "gates",
  },
] as const;

describe.each(ROUNDS)("a refusal of $of", ({ judged, round, judgedBy }) => {
  it("is kept as it was asked, once the stream is ready for its repair", () => {
    const { after } = told(TEST_POLICY, judged, refusedAtOnce);
    expect(after).toMatchObject({ status: "ready", attempt: 2 });
    expect(roundKeptBy(after)).toStrictEqual(round);
  });

  it("is the cause that the park says, and that the state gives back, when the repair is stopped outside", () => {
    const turn = told(TEST_POLICY, judged, refusedAtOnce, start, stoppedOutside);
    const outsideCause = { kind: "gate", gate: "tests", judgedBy };
    const parked = { reason: "blocked_outside", detail: WHY_STOPPED_OUTSIDE, outsideCause };
    expect(turn.events[1]).toStrictEqual({ type: "StreamParked", ...parked });
    expect(turn.after).toMatchObject({ status: "parked", ...parked });
    expect(roundKeptBy(turn.after)).toStrictEqual(round);
  });

  it("is forgotten once the same work passes the gates that refused it, as a log may hold", () => {
    const { purpose } = round;
    const events = [
      { type: "GatesFailed", purpose, gate: "tests", detail: "1 failed" },
      { type: "GatesPassed", purpose },
    ].map((event) => StreamEventSchema.parse(event));
    const [failed, passing] = events.map((_, last) => events.slice(0, last + 1).reduce(evolve, judged));
    expect(failed && roundKeptBy(failed)).toStrictEqual(round);
    expect(passing && roundKeptBy(passing)).toBeUndefined();
  });
});

describe("a run stopped outside that answered no refusal", () => {
  it("parks the stream with a cause that names no gate", () => {
    const turn = told(TEST_POLICY, planned(), start, stoppedOutside);
    expect(turn.events[1]).toStrictEqual({
      type: "StreamParked",
      reason: "blocked_outside",
      detail: WHY_STOPPED_OUTSIDE,
      outsideCause: { kind: "no_gate" },
    });
    expect(turn.after).toMatchObject({ outsideCause: { kind: "no_gate" } });
  });

  it("is said to have met no refused gate also after a round that was refused once and then passed", () => {
    const next = told(
      TEST_POLICY,
      verifyingFirstStep(),
      refusedByGate,
      passed,
      sealed,
      start,
      stoppedOutside,
    );
    expect(next.events[1]).toMatchObject({ outsideCause: { kind: "no_gate" } });
  });
});

describe("a park that carries no cause outside", () => {
  it("gives none back, as in a log written before", () => {
    const parked = StreamEventSchema.parse({
      type: "StreamParked",
      reason: "blocked_outside",
      detail: WHY_STOPPED_OUTSIDE,
    });
    const state = evolve(told(TEST_POLICY, verifyingFirstStep(), refusedAtOnce).after, parked);
    expect(state).toMatchObject({ status: "parked", reason: "blocked_outside" });
    expect(state).not.toHaveProperty("outsideCause");
  });

  it("is what a cancel of the parked stream makes of it, while the round stays", () => {
    const parked = told(TEST_POLICY, verifyingFirstStep(), refusedAtOnce, start, stoppedOutside).after;
    const { after } = told(TEST_POLICY, parked, cancel);
    expect(after).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(after).not.toHaveProperty("outsideCause");
    expect(roundKeptBy(after)).toStrictEqual(roundKeptBy(parked));
  });
});

describe("the tries and the word of its owner that a stream had when its work was refused", () => {
  const everyRung = PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    replan: { times: 1 },
    routes: {
      ...TEST_POLICY.routes,
      diagnose: { runtime: "claude", model: "reader" },
      rescue: { runtime: "claude", model: "strongest" },
      compete: [{ runtime: "codex" }],
    },
  });

  it("are those of then, on the last rung before a new plan and after it", () => {
    const again = [refusedAtOnce, start, ran];
    const last = told(
      everyRung,
      verifyingFirstStep(everyRung),
      refusedAtOnce,
      diagnosed,
      start,
      ran,
      ...again,
      refusedAtOnce,
    );
    expect(last.after).toMatchObject({ status: "replanning" });
    expect(roundKeptBy(last.after)).toMatchObject({
      attempt: 3,
      rescued: true,
      contender: 0,
      diagnosis: { kind: "found" },
      replans: 0,
    });
    const after = told(everyRung, last.after, plannedAs(TWO_STEPS), start, ran, refusedAtOnce).after;
    expect(roundKeptBy(after)).toMatchObject({
      attempt: 1,
      rescued: false,
      contender: undefined,
      replans: 1,
    });
  });

  it("say that an earlier run of the step passed its time limit", () => {
    const { after } = told(TEST_POLICY, planned(), start, pastLimit(80), start, ran, refusedAtOnce);
    expect(roundKeptBy(after)).toMatchObject({ attempt: 1, passedTimeLimit: true });
  });

  it("hold what was let in, though the refusal before the trunk and the park both take that word back", () => {
    const { after } = told(TEST_POLICY, letIn(TEST_POLICY, NAMED_CHANGES.secret), {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "gates_next" },
    });
    const parked = told(TEST_POLICY, after, refusedAtOnce, start, stoppedOutside).after;
    expect(parked).toMatchObject({ at: { letIn: undefined, reviewRound: 0 } });
    expect(roundKeptBy(parked)).toMatchObject({ reviewRound: 1, letIn: { head: SEALED, tier: "T3" } });
  });
});
