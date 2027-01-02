import { describe, expect, it } from "vitest";
import type { TrunkComparison } from "../comparison/trunk-comparison.ts";
import { evolve } from "../evolve/evolve.ts";
import { CommitIdSchema } from "../plan/plan.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { progressWithoutStatusFields } from "../state/progress.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { awaitingBothRounds, reverifyingOnTop, SIDES, toldBy } from "../testing/both-rounds.ts";
import {
  approved,
  cancel,
  cancelled,
  changed,
  checkingWholeChange,
  clashed,
  effectsOfTurn,
  letIn,
  mergedBeforeTrunkWasRead,
  NAMED_CHANGES,
  ONE_STEP,
  passed,
  planned,
  ran,
  rejected,
  resume,
  reviewing,
  sealed,
  start,
  tellUpToEntryGates,
  told,
} from "../testing/telling.ts";
import { leaveOutTrunkCompared } from "../testing/trunk-comparisons.ts";
import { apply } from "../testing/walk.ts";

const commitAt = (digit: string) => CommitIdSchema.parse(digit.repeat(40));
const [FIRST, SECOND, THIRD] = [commitAt("1"), commitAt("2"), commitAt("3")];

const entryOf = (commit: string, ...paths: string[]) => ({
  commit,
  title: `feat: ${commit.slice(0, 2)}`,
  paths,
});

const comparedUpTo = (to: string, from: string, ...paths: string[]) => ({
  type: "RecordTrunkCompared",
  from,
  to,
  entries: [entryOf(to, ...paths)],
  pathsOfStream: ["src/model.ts"],
});
const touching = comparedUpTo(SECOND, FIRST, "docs/a.md", "src/model.ts");
const notTouching = comparedUpTo(SECOND, FIRST, "docs/a.md");
const touched = { type: "ReportTrunkTouchesWork", ask: 0 };

const unansweredOf = (state: StreamState): TrunkComparison | undefined => state.comparedWithTrunk?.unanswered;

const tell = (state: StreamState, ...commands: object[]) => told(TEST_POLICY, state, ...commands);

const tellAsWritten = (state: StreamState, command: object) =>
  apply(state, StreamCommandSchema.parse(command), TEST_POLICY);

const WITH_NO_SESSION_NEXT: Readonly<Record<string, StreamState>> = {
  verifying: tell(planned(), start, ran).after,
  sealing: tell(planned(), start, ran, passed).after,
  checking: checkingWholeChange(),
  assessing: tell(planned(TEST_POLICY, ONE_STEP), start, ran, passed, sealed).after,
  reviewing: reviewing(),
  integrating: tell(reviewing(), approved).after,
  reverifying: reverifyingOnTop(),
  proving: tellUpToEntryGates(),
};

describe("a stream compared with the trunk", () => {
  it("records the files that matter of each entry, and is given nothing to do for it", () => {
    const turn = tell(planned(), touching);
    expect(turn.events).toStrictEqual([
      { type: "TrunkCompared", from: FIRST, to: SECOND, entries: [entryOf(SECOND, "src/model.ts")] },
    ]);
    expect(effectsOfTurn(turn)).toEqual([]);
    expect(leaveOutTrunkCompared(turn.after)).toStrictEqual(turn.before);
    expect(unansweredOf(turn.after)).toStrictEqual({
      from: FIRST,
      to: SECOND,
      entries: [entryOf(SECOND, "src/model.ts")],
    });
  });

  it("records nothing of a trunk that it was compared with before, the last one or one before it", () => {
    const twice = tell(planned(), touching, comparedUpTo(THIRD, SECOND)).after;
    for (const again of [touching, comparedUpTo(THIRD, FIRST, "src/model.ts")])
      expect(tell(twice, again)).toMatchObject({ events: [], after: twice });
  });

  it("joins a later comparison to the one that no run answered", () => {
    const { after } = tell(planned(), touching, comparedUpTo(THIRD, SECOND, "docs/a.md"));
    expect(unansweredOf(after)).toStrictEqual({
      from: FIRST,
      to: THIRD,
      entries: [entryOf(SECOND, "src/model.ts"), entryOf(THIRD)],
    });
  });

  it("is taken while it is parked with a plan, and kept when it is taken up", () => {
    const parked = cancelled(TEST_POLICY, planned());
    const compared = tell(parked, touching);
    expect(compared.events.map(({ type }) => type)).toEqual(["TrunkCompared"]);
    expect(compared.after.status).toBe("parked");
    expect(unansweredOf(tell(compared.after, resume).after)).toStrictEqual(unansweredOf(compared.after));
  });

  it.each([
    ["was not asked", ABSENT],
    ["waits for a plan", tell(ABSENT, { type: "OpenStream", intent: "a request" }).after],
    [
      "was parked with no plan",
      cancelled(TEST_POLICY, tell(ABSENT, { type: "OpenStream", intent: "a" }).after),
    ],
    ["is told to stop", tell(planned(), start, cancel).after],
    ["is in the trunk", mergedBeforeTrunkWasRead()],
  ])("is refused while it %s", (_name, state) => {
    expect(tell(state, touching)).toMatchObject({ events: [], after: state });
    const event = { type: "TrunkCompared", from: FIRST, to: SECOND, entries: [entryOf(SECOND)] };
    expect(evolve(state, StreamEventSchema.parse(event)).status).toBe("inconsistent");
  });
});

describe("a stream whose work the trunk touches", () => {
  it.each(Object.entries(WITH_NO_SESSION_NEXT))(
    "waits to start a run of the step it is at while it is %s",
    (status, state) => {
      expect(state.status).toBe(status);
      const { before, events, after } = tell(state, touching, touched);
      if (!("plan" in before)) throw new Error(before.status);
      const { step, attempt } = before;
      expect(events).toStrictEqual([{ type: "StepRunForTrunkGranted", step, attempt }]);
      expect(after).toMatchObject({
        status: "ready",
        step,
        attempt,
        ask: before.ask,
        session: before.session,
        spentMicroUsd: before.spentMicroUsd,
        plan: before.plan,
        interrupted: true,
        startsClean: false,
        feedback: undefined,
        reviewRound: 0,
        comparedWithTrunk: before.comparedWithTrunk,
      });
      const run = tell(after, start);
      const [effect] = effectsOfTurn(run);
      expect(effect).toMatchObject({ kind: "ExecuteRun", step, attempt, continues: { interrupted: true } });
      expect(effect).not.toHaveProperty("clean");
    },
  );

  it("is refused a run while it is about to have one, has one, or is stopped", () => {
    const report = { ...touched, ask: 2 };
    const states = [
      tell(planned(), touching).after,
      tell(planned(), start, touching).after,
      cancelled(TEST_POLICY, tell(planned(), touching).after),
      mergedBeforeTrunkWasRead(),
    ];
    for (const before of states) {
      expect(
        tellAsWritten(before, "ask" in before && before.ask > 0 ? { ...report, ask: before.ask } : report)
          .events,
      ).toEqual([]);
      const event = StreamEventSchema.parse({ type: "StepRunForTrunkGranted", step: 0, attempt: 1 });
      expect(evolve(before, event).status).toBe("inconsistent");
    }
  });

  it("is refused a run when it was not compared, when no entry touches its work and under another ask", () => {
    const state = reviewing();
    expect(tell(state, touched).events).toEqual([]);
    expect(tell(state, notTouching, touched).events).toEqual([]);
    const compared = tell(state, touching).after;
    if (!("ask" in compared)) throw new Error(compared.status);
    const late = { type: "ReportTrunkTouchesWork", ask: compared.ask - 1 };
    expect(tellAsWritten(compared, late).events).toEqual([]);
  });

  it("is given a run for an earlier entry when the last one does not touch its work", () => {
    const { events } = tell(reviewing(), touching, comparedUpTo(THIRD, SECOND), touched);
    expect(events.map(({ type }) => type)).toEqual(["StepRunForTrunkGranted"]);
  });

  it.each(SIDES)("takes the word under the ask of its %s when it waits for both rounds", (side) => {
    const both = tell(awaitingBothRounds(), touching).after;
    const { events, after } = toldBy(side, TEST_POLICY, both, touched);
    expect(events.map(({ type }) => type)).toEqual(["StepRunForTrunkGranted"]);
    expect(after.status).toBe("ready");
  });

  it("takes no late answer of what it waited for before", () => {
    const before = tell(reviewing(), touching).after;
    const { after } = tell(before, touched);
    const late = { ...approved, ask: "ask" in before ? before.ask : 0 };
    expect(tellAsWritten(after, late)).toMatchObject({ events: [], after });
  });
});

describe("the rounds and the word of its owner, once a stream goes back for the trunk", () => {
  const afterTwoRounds = tell(reviewing(), rejected, start, ran, passed, sealed, changed()).after;

  it("counts its reviews anew, as after a clash", () => {
    expect(afterTwoRounds).toMatchObject({ status: "reviewing", reviewRound: 2 });
    const again = tell(afterTwoRounds, touching, touched, start, ran, passed, sealed, changed()).after;
    expect(again).toMatchObject({ status: "reviewing", reviewRound: 1 });
  });

  it("keeps an authorization as a clash does, and its change is read again", () => {
    const authorized = letIn(TEST_POLICY, NAMED_CHANGES.secret);
    const granted = tell(authorized, touching, touched).after;
    const afterClash = tell(authorized, clashed).after;
    if (granted.status !== "ready" || afterClash.status !== "ready") throw new Error(granted.status);
    expect(granted.letIn).toBeDefined();
    expect(granted.letIn).toStrictEqual(afterClash.letIn);
    expect(granted.reviewRound).toBe(afterClash.reviewRound);
  });

  it("leaves behind the round that refused it and the short mend that was open", () => {
    const { after } = tell(planned(), start, ran, touching);
    if (after.status !== "verifying") throw new Error(after.status);
    const refusedRound = { ...after, purpose: "step", refusedBy: "gates", gate: "tests" } as const;
    const openMend = { commit: SECOND, lines: [{ path: "src/model.ts", line: 3, wrong: "`<=` for `<`" }] };
    const feedback = { kind: "gate_failed", gate: "tests", detail: "One test fails." } as const;
    const before = { ...after, openMend, refusedRound, feedback, startsClean: true, reviewRound: 2 };
    const granted = tell(before, touched).after;
    expect(granted).toStrictEqual({
      ...progressWithoutStatusFields(before),
      status: "ready",
      interrupted: true,
      startsClean: false,
      feedback: undefined,
      refusedRound: undefined,
      openMend: undefined,
      reviewRound: 0,
      hold: undefined,
      comparedWithTrunk: before.comparedWithTrunk,
    });
  });

  it("is at the step and the attempt that the event says", () => {
    const granted = StreamEventSchema.parse({ type: "StepRunForTrunkGranted", step: 1, attempt: 3 });
    expect(evolve(reviewing(), granted)).toMatchObject({ status: "ready", step: 1, attempt: 3 });
  });

  it("is not one that a stream with no plan, or one that is over, may be given", () => {
    const opened = tell(ABSENT, { type: "OpenStream", intent: "a request" }).after;
    const states = [ABSENT, opened, tell(opened, start).after, tell(planned(), start, cancel).after];
    expect(states.map(({ status }) => status)).toEqual(["absent", "queued", "planning", "stopping"]);
    const granted = StreamEventSchema.parse({ type: "StepRunForTrunkGranted", step: 0, attempt: 1 });
    for (const state of states) expect(evolve(state, granted).status).toBe("inconsistent");
  });
});
