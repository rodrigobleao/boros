import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../policy/policy.ts";
import type { StreamCommand } from "../state/commands.ts";
import type { StreamEvent } from "../state/events.ts";
import { findChecksAwaitedBy } from "../state/evolution.ts";
import type { StreamState } from "../state/state.ts";
import { policyWithLadderSoonAtItsEnd } from "../testing/arbitraries.ts";
import { readyToEnter } from "../testing/joined-clashes.ts";
import { commitNumber, type Turn, walkFrom } from "../testing/walk.ts";
import { CLASHING_WITH_TRUNK } from "../testing/walk-examples.ts";

const ONE_STEP_OF_WORK = [{ title: "Do the work", instructions: "Do it." }];
const ENTERS_ONCE_ASKED_TIMES = 4;
const FIRST_COMMIT_OF_JOININGS = 1_000;

const choices = fc.array(fc.nat(), { minLength: 20, maxLength: 50, size: "max" });
const drawn = await fc.sample(fc.tuple(policyWithLadderSoonAtItsEnd, choices), { numRuns: 800, seed: 23 });

function walkThroughManyJoinings(limits: Policy, picks: readonly number[]): Turn[] {
  let asked = 0;
  const joinInsteadOfEntering = (command: StreamCommand): StreamCommand => {
    if (command.type !== "ReportIntegration" || command.outcome.kind !== "merged") return command;
    asked += 1;
    if (asked % ENTERS_ONCE_ASKED_TIMES === 0) return command;
    const head = commitNumber(FIRST_COMMIT_OF_JOININGS + 2 * asked);
    const onto = commitNumber(FIRST_COMMIT_OF_JOININGS + 2 * asked + 1);
    const commits = { head, from: command.outcome.commit, onto };
    return { ...command, outcome: { kind: "joined", ...commits, files: CLASHING_WITH_TRUNK } };
  };
  return walkFrom(readyToEnter(), ONE_STEP_OF_WORK, limits, picks, true, joinInsteadOfEntering);
}

type Joining = {
  readonly head: string;
  readonly before: StreamState;
  readonly havePassedGates: boolean;
  readonly reviewsCostMicroUsd: number;
  readonly wasParkedSince: boolean;
};

type Known = {
  readonly unread: Joining | undefined;
  readonly lastApproved: string | undefined;
  readonly isUndoneAndUnanswered: boolean;
};

type Followed = { readonly turn: Turn; readonly before: Known; readonly after: Known };

function didGatesPass({ command }: Turn): boolean {
  if (command.type === "ReportLocalGatesPassed") return true;
  return command.type === "ReportGates" && command.outcome.kind === "passed";
}

function changeUnread(known: Known, change: (unread: Joining) => Partial<Joining>): Known {
  const { unread } = known;
  return unread === undefined ? known : { ...known, unread: { ...unread, ...change(unread) } };
}

function addCostOf(event: StreamEvent, known: Known): Known {
  if (!("usage" in event) || event.usage === undefined) return known;
  const { costMicroUsd } = event.usage;
  return changeUnread(known, (unread) => ({
    reviewsCostMicroUsd: unread.reviewsCostMicroUsd + costMicroUsd,
  }));
}

function knownAfter(known: Known, turn: Turn, event: StreamEvent): Known {
  switch (event.type) {
    case "ClashJoined":
      return {
        ...known,
        isUndoneAndUnanswered: false,
        unread: {
          head: event.head,
          before: turn.before,
          havePassedGates: false,
          reviewsCostMicroUsd: 0,
          wasParkedSince: false,
        },
      };
    case "StreamRebased":
      return changeUnread(known, () => ({ havePassedGates: false }));
    case "JoinedReviewAsked":
      return changeUnread(known, () => ({ havePassedGates: didGatesPass(turn) }));
    case "StreamParked":
      return changeUnread(known, () => ({ wasParkedSince: true }));
    case "ReviewPassed":
      if (!known.unread?.havePassedGates) return known;
      return { ...known, unread: undefined, lastApproved: known.unread.head };
    case "JoiningUndone":
      return { ...known, unread: undefined, isUndoneAndUnanswered: true };
    default:
      return addCostOf(event, known);
  }
}

function followJoinings(turns: readonly Turn[]): Followed[] {
  let known: Known = { unread: undefined, lastApproved: undefined, isUndoneAndUnanswered: false };
  return turns.map((turn) => {
    const before = known;
    const hasTrunkAnswered = turn.command.type === "ReportIntegration" && turn.events.length > 0;
    const answered = hasTrunkAnswered ? { ...known, isUndoneAndUnanswered: false } : known;
    known = turn.events.reduce((reached, event) => knownAfter(reached, turn, event), answered);
    return { turn, before, after: known };
  });
}

const walks = drawn.map(([limits, picks]) => followJoinings(walkThroughManyJoinings(limits, picks)));
const followed = walks.flat();
const undoings = followed.flatMap(({ turn, before }) => {
  const undone = turn.events.find(({ type }) => type === "JoiningUndone");
  if (undone?.type !== "JoiningUndone" || before.unread === undefined) return [];
  const costOfLastReview = turn.events.reduce((cost, event) => {
    const isReview = event.type === "ReviewRejected" || event.type === "ReviewFailed";
    return isReview ? cost + event.usage.costMicroUsd : cost;
  }, 0);
  return [{ joining: before.unread, lastApproved: before.lastApproved, undone, costOfLastReview, turn }];
});

const whereItWaits = (state: StreamState): StreamState =>
  state.status === "parked" || state.status === "stopping" ? state.at : state;

const NO_PROGRESS = new Set(
  "status ask lastAsk head awaits doubts unheld oncePassed joiningUndone urgent record".split(" "),
);
const FORGOTTEN_BY_A_PARK = new Set(["letIn", "partOfBoros", "wasRequestCalledInvalid"]);

function progressToCompare(state: StreamState, wasParked: boolean): object {
  const isCompared = ([name]: readonly [string, unknown]) =>
    !NO_PROGRESS.has(name) &&
    name !== "spentMicroUsd" &&
    name !== "otherHolds" &&
    !(wasParked && FORGOTTEN_BY_A_PARK.has(name));
  return Object.fromEntries(Object.entries(state).filter(isCompared));
}

const spentIn = (state: StreamState) => ("spentMicroUsd" in state ? state.spentMicroUsd : 0);

describe("a stream whose clashes a program joins one after the other, whatever else happens to it", () => {
  it("is asked of the trunk, at the checks or in the trunk only after the gates and the review of its last joining", () => {
    const unread = followed.filter(({ after }) => after.unread !== undefined);
    const places = unread.map(({ turn }) => {
      const at = whereItWaits(turn.after);
      expect(findChecksAwaitedBy(at)).toBeUndefined();
      return at.status;
    });
    expect([...new Set(places)].sort()).toEqual(["reverifying", "reviewing"]);
    const entered = followed.filter(({ turn }) => turn.after.status === "merged");
    expect(entered.some(({ after }) => after.lastApproved !== undefined)).toBe(true);
  });

  it("has no run between a joining that was undone and the answer of the trunk to that", () => {
    const undone = followed.filter(({ after }) => after.isUndoneAndUnanswered);
    expect([...new Set(undone.map(({ turn }) => whereItWaits(turn.after).status))]).toEqual(["integrating"]);
    expect(undone.some(({ turn }) => turn.after.status === "parked")).toBe(true);
  });

  it("has the progress it had before a joining once that one is undone, but for what its review cost", () => {
    const parkedAndNot = new Set(undoings.map(({ joining }) => joining.wasParkedSince));
    expect(parkedAndNot).toEqual(new Set([false, true]));
    expect(new Set(undoings.map(({ undone }) => undone.refusal.kind))).toEqual(
      new Set(["gate", "review", "no_verdict", "clashed_again"]),
    );
    for (const { joining, costOfLastReview, turn } of undoings) {
      const { before, wasParkedSince, reviewsCostMicroUsd } = joining;
      expect(progressToCompare(turn.after, wasParkedSince)).toEqual(
        progressToCompare(before, wasParkedSince),
      );
      expect(spentIn(turn.after)).toBe(spentIn(before) + reviewsCostMicroUsd + costOfLastReview);
    }
  });

  it("goes back to the head it was joined from and no further, also to one that was joined before", () => {
    for (const { joining, undone, turn } of undoings) {
      expect(undone.head).toBe(joining.head);
      expect(joining.before).toHaveProperty("head", undone.from);
      expect(turn.after).toMatchObject({ status: "integrating", head: undone.from });
    }
    const overAnApprovedOne = undoings.filter(({ undone, lastApproved }) => undone.from === lastApproved);
    expect(overAnApprovedOne.length).toBeGreaterThan(0);
    const approvedOverApproved = followed.filter(
      ({ before, after }) => before.lastApproved !== undefined && before.lastApproved !== after.lastApproved,
    );
    expect(approvedOverApproved.length).toBeGreaterThan(0);
  });
});
