import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Route } from "../plan/run.ts";
import { EndingShortOfTrunkSchema } from "../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { unreadable } from "../state/evolution.ts";
import { ABSENT, isUnfinished, type StreamState, type StreamStatus } from "../state/state.ts";
import { plan, policy, TEST_POLICY } from "./arbitraries.ts";
import { cancelled, planned } from "./telling.ts";
import { answers, commitNumber, walk } from "./walk.ts";

const WALK_COUNT = 3_000;
const WALK_SEED = 1;
const SAME_WALKS_EVERY_TIME = { numRuns: WALK_COUNT, seed: WALK_SEED };
const WITHOUT_SHRINKING = { endOnFailure: true };

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const startOfWalk = fc.tuple(plan, policy, choices);

const drawnTurns = (await fc.sample(startOfWalk, SAME_WALKS_EVERY_TIME)).flatMap(([steps, limits, picks]) =>
  walk(steps, limits, picks, true),
);

type Reach = "reached" | { readonly neverReachedBecause: string };

const REACH_OF_STATUS: Record<StreamStatus, Reach> = {
  absent: "reached",
  queued: "reached",
  planning: "reached",
  ready: "reached",
  running: "reached",
  verifying: "reached",
  diagnosing: "reached",
  replanning: "reached",
  analyzing: "reached",
  sealing: "reached",
  checking: "reached",
  assessing: "reached",
  reviewing: "reached",
  integrating: "reached",
  reverifying: "reached",
  proving: "reached",
  stopping: "reached",
  merged: "reached",
  divided: "reached",
  parked: "reached",
  inconsistent: {
    neverReachedBecause:
      "A walk records only what the kernel decides, and that always follows what came before.",
  },
};

const EVENTS_THAT_MAY_NAME_A_PART: ReadonlySet<StreamEvent["type"]> = new Set([
  "RunSucceeded",
  "RunFailed",
  "RunWithoutTurn",
  "StepDiagnosed",
  "ReviewRejected",
]);

const EVENT_TYPES = StreamEventSchema.options.map((option) => option.shape.type.value);

describe("the walks that a property draws", () => {
  it("find an answer for every state that has work ahead of it", async () => {
    await fc.assert(
      fc.property(startOfWalk, ([steps, limits, picks]) => {
        const unanswered = walk(steps, limits, picks, true)
          .map(({ after }) => after)
          .filter((state) => isUnfinished(state) && answers(state, 0, steps).length === 0)
          .map(({ status }) => status);
        expect(unanswered, "statuses with work ahead that got no answer").toEqual([]);
      }),
      { ...SAME_WALKS_EVERY_TIME, ...WITHOUT_SHRINKING },
    );
  });

  it("reach every status, but for the ones that no walk can reach", () => {
    const reached = new Set<string>(drawnTurns.flatMap(({ before, after }) => [before.status, after.status]));
    const statuses = Object.entries(REACH_OF_STATUS);
    const missed = statuses.filter(([status, reach]) => reach === "reached" && !reached.has(status));
    const wronglyMarked = statuses.filter(([status, reach]) => reach !== "reached" && reached.has(status));
    expect(missed, "statuses that no walk reached").toEqual([]);
    expect(wronglyMarked, "statuses marked as never reached that a walk reached").toEqual([]);
  });

  it("produce every kind of event", () => {
    const produced = new Set(drawnTurns.flatMap(({ events }) => events.map((event) => event.type)));
    const missed = EVENT_TYPES.filter((type) => !produced.has(type));
    expect(missed, "kinds of event that no walk produced").toEqual([]);
  });

  it("have the vendor call the request of every kind of session invalid, and stop a stream for it", () => {
    const events = drawnTurns.flatMap((turn) => turn.events);
    const works = events.flatMap((event) => (event.type === "RequestCalledInvalid" ? [event.work] : []));
    expect([...new Set(works)].sort()).toEqual([
      "analysis",
      "diagnosis",
      "planning",
      "replanning",
      "review",
      "run",
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "StreamParked", reason: "vendor_refused_request" }),
    );
  });

  it("send a change back, to the same hands and to the rescue, for a repair that needs the trunk as it is now and for one that does not", () => {
    const sentBack = drawnTurns.flatMap(({ events }) =>
      events.flatMap((event) => {
        if (event.type !== "StepRetryGranted" || event.feedback.kind !== "review_rejected") return [];
        const needsIt = event.feedback.findings.some(({ needsCurrentTrunk }) => needsCurrentTrunk === true);
        return [`${event.rescue ? "the rescue" : "the same hands"}, ${needsIt ? "needs it" : "does not"}`];
      }),
    );
    expect([...new Set(sentBack)].sort()).toEqual([
      "the rescue, does not",
      "the rescue, needs it",
      "the same hands, does not",
      "the same hands, needs it",
    ]);
  });

  it("read a trunk green on checks that ran and on an earlier run that it stands on", () => {
    const green = drawnTurns.flatMap(({ events }) => events.filter(({ type }) => type === "TrunkPassed"));
    expect(new Set(green.map((event) => "standsOn" in event))).toEqual(new Set([true, false]));
  });

  it("forecast a plan and a new plan from like streams, from all merged streams and from the policy", () => {
    const bases = drawnTurns.flatMap(({ events }) =>
      events.flatMap((event) =>
        event.type === "StreamPlanned" || event.type === "StreamReplanned"
          ? [`${event.type}, ${event.forecast?.basis}`]
          : [],
      ),
    );
    expect([...new Set(bases)].sort()).toEqual([
      "StreamPlanned, all_streams",
      "StreamPlanned, like_streams",
      "StreamPlanned, policy",
      "StreamReplanned, all_streams",
      "StreamReplanned, like_streams",
      "StreamReplanned, policy",
    ]);
  });

  it("ask an analyst on each route of its role, and send it from each one to the other or leave it there", () => {
    const routeSaid = (standsInFor: Route | undefined) =>
      standsInFor === undefined ? "its own" : "the other";
    const asked = drawnTurns.flatMap(({ events }) =>
      events.flatMap((event) => {
        if (event.type === "AnalystAsked") return [`asked, ${routeSaid(event.standsInFor)}`];
        if (event.type !== "AnalystPostponed") return [];
        return [
          `put off, ${event.movesTo === undefined ? "the same" : routeSaid(event.movesTo.standsInFor)}`,
        ];
      }),
    );
    expect([...new Set(asked)].sort()).toEqual([
      "asked, its own",
      "asked, the other",
      "put off, its own",
      "put off, the other",
      "put off, the same",
    ]);
  });

  it("park a stream before and after it has its plan, for each way that one it was to come after may end", () => {
    const endings = drawnTurns.flatMap(({ before, command, after }) =>
      command.type === "AfterEnded" && after.status === "parked" && before.status !== "parked"
        ? [`${before.status}, ${command.how}`]
        : [],
    );
    const expected = ["queued", "ready"].flatMap((status) =>
      EndingShortOfTrunkSchema.options.map((how) => `${status}, ${how}`),
    );
    expect([...new Set(endings)].sort()).toEqual(expected.sort());
  });

  it("tell a stream parked for the end of one that another ended, in each way, and take it up after that", () => {
    const seconds = drawnTurns.flatMap(({ before, command, events }, index) => {
      if (command.type !== "AfterEnded" || events.length === 0 || before.status !== "parked") return [];
      const { how, cameAfter } = command;
      const next = drawnTurns[index + 1];
      const isTakenUpNext = next?.command.type === "ResumeStream" && next.events.length > 0;
      return [{ how, isOfAnother: !before.detail.includes(` ${cameAfter},`), isTakenUpNext }];
    });
    const ofAnother = seconds.filter(({ isOfAnother }) => isOfAnother);
    expect([...new Set(ofAnother.map(({ how }) => how))].sort()).toEqual(
      [...EndingShortOfTrunkSchema.options].sort(),
    );
    expect(ofAnother.some(({ isTakenUpNext }) => isTakenUpNext)).toBe(true);
  });

  it("give a stream another name to come after wherever it may still wait on one, and nowhere else", () => {
    const told = drawnTurns.filter(({ command }) => command.type === "ReplaceAfter");
    const taken = told.filter(({ events }) => events.length > 0).map(({ before }) => before.status);
    const refused = told.filter(({ events }) => events.length === 0).map(({ before }) => before.status);
    expect([...new Set(taken)].sort()).toEqual(["parked", "queued", "ready"]);
    expect(refused.length).toBeGreaterThan(0);
  });

  it("report a part of boros in every event that may name one, and in some of each name none", () => {
    const seen = drawnTurns.flatMap(({ events }) =>
      events.flatMap((event) => {
        const holders = event.type === "ReviewRejected" ? event.findings : [event];
        return EVENTS_THAT_MAY_NAME_A_PART.has(event.type)
          ? holders.map((holder) => `${event.type}, ${"partOfBoros" in holder ? "named" : "none"}`)
          : [];
      }),
    );
    const expected = [...EVENTS_THAT_MAY_NAME_A_PART].flatMap((type) => [`${type}, named`, `${type}, none`]);
    expect([...new Set(seen)].sort()).toEqual(expected.sort());
  });

  it("park a stream whose tries are spent with the cause in the work and in boros, for either reason", () => {
    const parks = drawnTurns.flatMap(({ events }) =>
      events.flatMap((event) =>
        event.type === "StreamParked" && event.causeLiesIn !== undefined
          ? [`${event.reason}, ${event.causeLiesIn.kind}`]
          : [],
      ),
    );
    expect([...new Set(parks)].sort()).toEqual([
      "attempts_exhausted, boros",
      "attempts_exhausted, work",
      "review_not_converging, boros",
      "review_not_converging, work",
    ]);
  });

  it("tell of processes that were ended, left by a run and by gates, also of a stream that stops or is over", () => {
    const told = drawnTurns.flatMap(({ before, command }) =>
      command.type === "RecordProcessesEnded" ? [{ status: before.status, work: command.work }] : [],
    );
    expect(told.map(({ status }) => status)).toEqual(
      expect.arrayContaining(["running", "verifying", "integrating", "stopping", "parked", "merged"]),
    );
    expect(new Set(told.map(({ work }) => work))).toEqual(new Set(["run", "gates"]));
  });

  it("take up again a stream that was parked for the end of another", () => {
    const takenUp = drawnTurns.filter(
      ({ before, after }) =>
        before.status === "parked" && before.reason === "after_ended" && after.status !== "parked",
    );
    expect(takenUp.length).toBeGreaterThan(0);
  });
});

describe("a stream that waits for nothing", () => {
  const waitingForNothing: StreamState[] = [
    ABSENT,
    { status: "merged", commit: commitNumber(1), trunk: { kind: "read", verdict: "green" } },
    cancelled(TEST_POLICY, planned()),
    unreadable(planned()),
  ];

  it.each(waitingForNothing)("gets no answer while it is $status", (state) => {
    expect(isUnfinished(state)).toBe(false);
    expect(answers(state, 0)).toEqual([]);
  });
});

describe("a stream in the trunk whose trunk is not read yet", () => {
  it("gets what the checks could say of the trunk, at the reading that it waits for", () => {
    const commit = commitNumber(1);
    const told = answers({ status: "merged", commit, trunk: { kind: "asked", reading: 2 } }, 7);
    expect(
      told.map((command) => (command.type === "ReportTrunk" ? command.outcome.kind : command.type)),
    ).toEqual(["passed", "passed", "refused", "unread"]);
    expect(told).toContainEqual({
      type: "ReportTrunk",
      commit,
      reading: 2,
      outcome: { kind: "passed", standsOn: { address: "https://forge.test/shop/runs/8", number: 8 } },
    });
    expect(told).toContainEqual({
      type: "ReportTrunk",
      commit,
      reading: 2,
      outcome: { kind: "refused", gate: "tests", detail: "1 test failed at turn 7" },
    });
    expect(told).toContainEqual({
      type: "ReportTrunk",
      commit,
      reading: 2,
      outcome: { kind: "unread", why: "no check was started for it" },
    });
    expect(told.every((command) => command.type === "ReportTrunk" && command.reading === 2)).toBe(true);
  });
});
