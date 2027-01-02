import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import type { StreamId } from "../../shared/ids.ts";
import { unreadable } from "../../state/evolution.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  originNamed,
  type StreamKeptWithLog,
  streamWithoutEvents,
  tellStreamAt,
} from "../../testing/streams-with-logs.ts";
import {
  approved,
  authorize,
  cancel,
  changed,
  clashed,
  gatesNext,
  NAMED_CHANGES,
  ONE_STEP,
  passed,
  passedHere,
  ran,
  rebasedAs,
  refusedByGate,
  refusedForGood,
  resume,
  roundOwed,
  SEALED,
  sealed,
  start,
} from "../../testing/telling.ts";
import { commitNumber, instantAt } from "../../testing/walk.ts";
import { findHeadReadyToEnter, linesOfStreamsReadyToEnter, type StreamWithLog } from "../entry-line.ts";

const ONLY_TEXT_ENTERS_BY_ITSELF = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
const { text, manifest } = NAMED_CHANGES;
const SHOP = originNamed("acme", "shop");
const NOW = instantAt(100);
const NOTHING_UNDER_WAY: ReadonlySet<StreamId> = new Set();

const plan = { type: "PlanStream", intent: "a request", plan: ONE_STEP };
const upToItsChange = [plan, start, ran, passed, sealed];
const readUpToItsVerdict = [...upToItsChange, changed(manifest)];
const rebased = rebasedAs(commitNumber(8));
const failedForGood = { type: "ReportEffectFailure", ask: 0, why: "the remote did not answer" };
const processesEnded = { type: "RecordProcessesEnded", work: "gates", effect: "effect-7", count: 2 };
const recorded = { type: "RecordChange", record: { address: "https://forge.test/shop/pull/7" } };
const repairedAndApproved = [start, ran, passed, sealed, changed(manifest), approved];

type Told = readonly [at: number, ...commands: object[]];

function streamTold(id: string, told: readonly Told[], limits: Policy = TEST_POLICY, origin = SHOP) {
  return told.reduce<StreamKeptWithLog>(
    (stream, [at, ...commands]) => tellStreamAt(limits, stream, at, ...commands),
    streamWithoutEvents(id, origin),
  );
}

const readyAt = (id: string, instant: number, ...later: readonly Told[]) =>
  streamTold(id, [[instant, ...upToItsChange, changed(text)], ...later]);

const linesOf = (streams: readonly StreamWithLog[], underWay = NOTHING_UNDER_WAY) =>
  linesOfStreamsReadyToEnter(streams, NOW, underWay);

const shopLine = (first: string, ...behind: string[]) => [{ ...SHOP, first, behind }];

describe("the head that a stream is to enter the trunk with", () => {
  it("is the one it was sealed with, and then the one it was put elsewhere with", () => {
    expect(findHeadReadyToEnter(readyAt("ready", 1).state)).toBe(SEALED);
    expect(findHeadReadyToEnter(readyAt("rebased", 1, [2, rebased]).state)).toBe(commitNumber(8));
  });

  it("is none while the stream is not in the line", () => {
    for (const told of [[plan], [plan, start], readUpToItsVerdict, [...readUpToItsVerdict, cancel]])
      expect(findHeadReadyToEnter(streamTold("elsewhere", [[1, ...told]]).state)).toBeUndefined();
  });
});

describe("the line of the streams ready to enter the trunk", () => {
  it("is in the order they became ready, and not in the order they were created", () => {
    const streams = [readyAt("third", 30), readyAt("first", 10), readyAt("second", 20)];
    expect(linesOf(streams)).toEqual(shopLine("first", "second", "third"));
  });

  it("is none when no stream is ready, whatever else the streams wait for", () => {
    const streams = [
      streamTold("ready-to-start", [[1, plan]]),
      streamTold("running", [[1, plan, start]]),
      streamTold("in-review", [[1, ...readUpToItsVerdict]]),
      streamTold("above-its-tier", [[1, ...readUpToItsVerdict, approved]], ONLY_TEXT_ENTERS_BY_ITSELF),
    ];
    expect(linesOf(streams)).toEqual([]);
  });

  const waysOfJoining: readonly (readonly [string, readonly Told[], Policy])[] = [
    [
      "its change was assessed with no review to come",
      [
        [5, ...upToItsChange],
        [20, changed(text)],
      ],
      TEST_POLICY,
    ],
    [
      "its review passed",
      [
        [5, ...readUpToItsVerdict],
        [20, approved],
      ],
      TEST_POLICY,
    ],
    [
      "it was let in",
      [
        [5, ...readUpToItsVerdict, approved],
        [20, authorize],
      ],
      ONLY_TEXT_ENTERS_BY_ITSELF,
    ],
    [
      "it was taken up again where the trunk was to take it",
      [
        [5, ...upToItsChange, changed(text), failedForGood],
        [20, resume],
      ],
      TEST_POLICY,
    ],
    [
      "it was taken up again where its gates were to run on top of the trunk",
      [
        [5, ...upToItsChange, changed(text), rebased, failedForGood],
        [20, resume],
      ],
      TEST_POLICY,
    ],
  ];
  it.each(waysOfJoining)("has a stream from the instant that %s", (_, told, limits) => {
    const streams = [streamTold("joined", told, limits), readyAt("later", 30), readyAt("earlier", 10)];
    expect(linesOf(streams)).toEqual(shopLine("earlier", "joined", "later"));
  });

  const waysOfLeaving: readonly (readonly [string, string, readonly object[]])[] = [
    ["clashed", "ready", [clashed]],
    ["was refused on top of the trunk", "ready", [rebased, ...refusedForGood]],
    ["was parked", "parked", [failedForGood]],
    ["was cancelled", "parked", [rebased, cancel]],
    [
      "entered the trunk",
      "merged",
      [{ type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: commitNumber(9) } }],
    ],
  ];
  it.each(waysOfLeaving)("has the next one first once the first %s", (_, status, ending) => {
    const waiting = [readyAt("next", 20), readyAt("last", 30)];
    const ended = readyAt("ended", 10, [40, ...ending]);
    expect(linesOf([readyAt("ended", 10), ...waiting])).toEqual(shopLine("ended", "next", "last"));
    expect(ended.state.status).toBe(status);
    expect(linesOf([ended, ...waiting])).toEqual(shopLine("next", "last"));
  });

  it.each([
    ["clashed and was repaired", [clashed], repairedAndApproved],
    ["was rebased, parked and taken up again", [rebased, failedForGood], [resume]],
  ])("has a stream that %s at the end, and what went on before does not count", (_, left, back) => {
    const again = readyAt("again", 10, [40, ...left], [50, ...back]);
    const streams = [again, readyAt("second", 20), readyAt("third", 30)];
    expect(linesOf(streams)).toEqual(shopLine("second", "third", "again"));
  });

  it("is one for each project of each organization, also when their names run together the same", () => {
    const readyIn = (id: string, instant: number, organization: string, project: string) =>
      streamTold(
        id,
        [[instant, ...upToItsChange, changed(text)]],
        TEST_POLICY,
        originNamed(organization, project),
      );
    const streams = [
      readyIn("shop-second", 40, "acme", "shop"),
      readyIn("site-second", 50, "acme", "site"),
      readyIn("shop-first", 10, "acme", "shop"),
      readyIn("site-first", 20, "acme", "site"),
      readyIn("elsewhere", 30, "other", "shop"),
      readyIn("run-together", 35, "acmes", "hop"),
    ];
    expect(linesOf(streams)).toEqual([
      { organization: "acme", project: "shop", first: "shop-first", behind: ["shop-second"] },
      { organization: "acme", project: "site", first: "site-first", behind: ["site-second"] },
      { organization: "other", project: "shop", first: "elsewhere", behind: [] },
      { organization: "acmes", project: "hop", first: "run-together", behind: [] },
    ]);
  });

  it("does not have a stream whose log holds an event that cannot be read, though it was ready before it", () => {
    const readUpToThere = readyAt("unreadable", 10);
    const streams = [{ ...readUpToThere, state: unreadable(readUpToThere.state) }, readyAt("next", 20)];
    expect(linesOf(streams)).toEqual(shopLine("next"));
  });
});

describe("the first of the line", () => {
  it.each([
    { when: "before it joined", told: [[5, plan, processesEnded, ...upToItsChange.slice(1), changed(text)]] },
    { when: "as soon as it joined", told: [[5, ...upToItsChange, changed(text), processesEnded]] },
    {
      when: "after another joined",
      told: [
        [5, ...upToItsChange, changed(text)],
        [30, processesEnded],
      ],
    },
  ] as const)(
    "stays the first, and any other stays behind it, when processes it left were ended $when",
    ({ told }) => {
      const first = streamTold("first", told);
      const second = readyAt("second", 20, [30, processesEnded]);
      expect(first.history.map(({ body }) => body.type)).toContain("ProcessesEnded");
      expect(linesOf([second, first])).toEqual(shopLine("first", "second"));
      expect(linesOf([second, readyAt("first", 5)])).toEqual(shopLine("first", "second"));
      expect(linesOf([second, readyAt("third", 25)])).toEqual(shopLine("second", "third"));
    },
  );

  it("is the one created first when two became ready at the same instant", () => {
    const [one, other] = [readyAt("one", 10), readyAt("other", 10)];
    expect(linesOf([one, other])).toEqual(shopLine("one", "other"));
    expect(linesOf([other, one])).toEqual(shopLine("other", "one"));
  });

  it.each([10, 5])(
    "is the one whose integration is under way, though the other was created first and became ready at %i",
    (instant) => {
      const [begun, other] = [readyAt("begun", 10), readyAt("other", instant)];
      const underWay = new Set([begun.id]);
      expect(linesOf([other, begun], underWay)).toEqual(shopLine("begun", "other"));
      expect(linesOf([begun, other], underWay)).toEqual(shopLine("begun", "other"));
    },
  );

  const backOnTopOfTheTrunk = [rebased, failedForGood, resume];
  const signsThatItWentOn: readonly (readonly [string, readonly object[], object])[] = [
    ["ChangeRecorded", [], recorded],
    ["StreamRebased", [], rebased],
    ["EntryGatesAwaited", [], gatesNext],
    ["OwedRoundAwaited", [], roundOwed],
    ["ChecksAwaited", backOnTopOfTheTrunk, passedHere],
    ["GatesAskedAgain", backOnTopOfTheTrunk, refusedByGate],
    ["GatesPassed", backOnTopOfTheTrunk, passed],
  ];
  it.each(signsThatItWentOn)(
    "is the one whose log has %s since it joined, though the clock was set back and another is under way",
    (type, joining, wentOn) => {
      const waiting = readyAt("begun", 10, [10, ...joining]);
      const begun = tellStreamAt(TEST_POLICY, waiting, 11, wentOn);
      const other = readyAt("other", 5);
      const underWay = new Set([other.id]);
      expect(begun.history.slice(waiting.history.length).map(({ body }) => body.type)).toEqual([type]);
      expect(linesOf([other, waiting])).toEqual(shopLine("other", "begun"));
      expect(linesOf([other, begun], underWay)).toEqual(shopLine("begun", "other"));
      expect(linesOf([begun, other], underWay)).toEqual(shopLine("begun", "other"));
    },
  );

  it("is not a stream that a held authorization followed its review, since its integration did not begin", () => {
    const beforeItsVerdict: readonly Told[] = [
      [1, ...readUpToItsVerdict, approved, authorize],
      [2, clashed, ...repairedAndApproved.slice(0, -1)],
    ];
    const held = streamTold("held", [...beforeItsVerdict, [20, approved]], ONLY_TEXT_ENTERS_BY_ITSELF);
    expect(held.history.slice(-2).map(({ body }) => body.type)).toEqual([
      "ReviewPassed",
      "AuthorizationHeld",
    ]);
    const streams = [held, readyAt("later", 30), readyAt("earlier", 10)];
    expect(linesOf(streams)).toEqual(shopLine("earlier", "held", "later"));
  });

  it("is the one under way of two whose logs show that their integration went on, as older logs may", () => {
    const [one, other] = [readyAt("one", 10, [30, rebased]), readyAt("other", 20, [30, rebased])];
    expect(linesOf([one, other], new Set([other.id]))).toEqual(shopLine("other", "one"));
  });

  it("keeps the instant it became ready at when it is rebased, asked again, passes its gates and goes back to the trunk", () => {
    const backToTheTrunk = readyAt(
      "back",
      10,
      [30, rebased],
      [31, refusedByGate],
      [32, passedHere],
      [33, passed],
    );
    expect(backToTheTrunk.state.status).toBe("integrating");
    expect(linesOf([readyAt("other", 20, [25, rebased]), backToTheTrunk])).toEqual(shopLine("back", "other"));
  });
});
