import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Actor } from "../../envelope/actor.ts";
import { type ParkReason, ParkReasonSchema } from "../../plan/plan.ts";
import { ActorIdSchema } from "../../shared/ids.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { MS_PER_MINUTE } from "../../shared/units.ts";
import { actor, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { RULE } from "../../testing/naming-parts.ts";
import { commitNumber } from "../../testing/walk.ts";
import { eventsSinceProgress, type Happened, revisitAt, revisitsSinceProgress } from "../revisit.ts";

const at = InstantSchema.parse(5_000);
const PASSING = [
  "effect_failed",
  "planning_failed",
  "review_failed",
  "runs_without_turn",
  "could_not_run",
  "vendor_refused_request",
] as const;
const reasons = fc.constantFrom(...ParkReasonSchema.options);

describe("a stream that stopped", () => {
  it.each(PASSING)("is taken up again after the wait of the policy when it stopped for %s", (reason) => {
    const due = revisitAt({ reason, at, revisits: 0 }, TEST_POLICY);
    expect(due).toBe(at + 10 * MS_PER_MINUTE);
  });

  it("is taken up again as many times as the policy says, and then left to its owner", () => {
    const stopped = { reason: "effect_failed", at } as const;
    expect(revisitAt({ ...stopped, revisits: 1 }, TEST_POLICY)).toBe(at + 10 * MS_PER_MINUTE);
    expect(revisitAt({ ...stopped, revisits: 2 }, TEST_POLICY)).toBeUndefined();
    expect(revisitAt({ ...stopped, revisits: 3 }, TEST_POLICY)).toBeUndefined();
  });

  it("is never taken up again by itself for a reason that waiting does not change", async () => {
    await fc.assert(
      fc.property(reasons, policy, fc.nat({ max: 9 }), (reason, limits, revisits) => {
        fc.pre(!PASSING.some((passing) => passing === reason));
        expect(revisitAt({ reason, at, revisits }, limits)).toBeUndefined();
      }),
    );
  });

  it("is taken up again only while the policy has turns left, and never before its wait", async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...PASSING), policy, fc.nat({ max: 9 }), (reason, limits, revisits) => {
        const due = revisitAt({ reason, at, revisits }, limits);
        if (revisits >= limits.revisit.times) expect(due).toBeUndefined();
        else expect(due).toBe(at + limits.revisit.afterMinutes * MS_PER_MINUTE);
      }),
    );
  });
});

const SYSTEM = { kind: "system" } as const;
const OWNER: Actor = { kind: "person", id: ActorIdSchema.parse("owner") };
const PROGRESS = ["StreamPlanned", "StreamReplanned", "StepSealed"] as const;
const REPEATED = [
  "ChangeRecorded",
  "GatesPassed",
  "GatesCouldNotRun",
  "SetupCouldNotRun",
  "StreamRebased",
  "RunStarted",
  "ProcessesEnded",
  "ChecksSent",
  "ChecksToldStuck",
  "StuckChecksWentOn",
  "WorkStartLost",
  "TrunkCompared",
  "StepRunForTrunkGranted",
  "UrgencySaid",
  "UrgencyTakenBack",
] as const;

type Unparked = Exclude<Happened["body"]["type"], "StreamParked">;

const happened = (type: Unparked, by: Actor = SYSTEM): Happened => ({
  body: { type },
  meta: { actor: by },
});
const parkedFor = (reason: ParkReason): Happened => ({
  body: { type: "StreamParked", reason },
  meta: { actor: SYSTEM },
});
const parkedAfterEnded = parkedFor("after_ended");
const reasonsOfItsOwn = reasons.filter((reason) => reason !== "after_ended");
const byItself = happened("StreamResumed");
const forNewVersion = (by: Actor = SYSTEM): Happened => ({
  body: { type: "StreamResumed", newVersion: { borosCommit: commitNumber(2), part: RULE } },
  meta: { actor: by },
});
const asOutsideTry = (by: Actor = SYSTEM): Happened => ({
  body: {
    type: "StreamResumed",
    outsideTry: { number: 1, because: { kind: "wait_over" }, asksAgain: "gates" },
  },
  meta: { actor: by },
});
const events: fc.Arbitrary<Happened> = fc.oneof(
  fc.constant(byItself),
  actor.map((by) => happened("StreamResumed", by)),
  fc.constantFrom(...PROGRESS, ...REPEATED).map((type) => happened(type)),
  reasonsOfItsOwn.map(parkedFor),
);
const histories = fc.array(events, { maxLength: 30 });
const resumesByItself = (history: readonly Happened[]) =>
  history.filter((event) => event.body.type === "StreamResumed" && event.meta.actor.kind === "system").length;

describe("the revisits of a stream", () => {
  it("are the times boros took it up by itself, when it never made progress", () => {
    const parked = parkedFor("effect_failed");
    expect(revisitsSinceProgress([parked, byItself, parked, byItself, parked])).toBe(2);
  });

  it.each(PROGRESS)("start over at %s", (type) => {
    expect(revisitsSinceProgress([byItself, byItself, happened(type), byItself])).toBe(1);
  });

  it("start over when its owner takes it up, and not when boros does", () => {
    expect(revisitsSinceProgress([byItself, byItself, happened("StreamResumed", OWNER), byItself])).toBe(1);
  });

  it.each(REPEATED)("do not start over at %s, which a revisit may repeat without moving the work", (type) => {
    expect(revisitsSinceProgress([byItself, happened(type), byItself])).toBe(2);
  });

  it("leave out each time it was taken up from a park as after_ended, whatever happened before and after", async () => {
    const eventsAround = fc.tuple(histories, reasonsOfItsOwn, histories);
    await fc.assert(
      fc.property(eventsAround, fc.integer({ min: 1, max: 5 }), ([before, reason, after], times) => {
        const waits = Array.from({ length: times }, () => [parkedAfterEnded, byItself]).flat();
        const stops = [parkedFor(reason), ...after];
        expect(revisitsSinceProgress([...before, ...waits, ...stops])).toBe(
          revisitsSinceProgress([...before, ...stops]),
        );
      }),
    );
  });

  it("neither grow nor start over when it is taken up because a new version of boros runs", () => {
    expect(revisitsSinceProgress([forNewVersion()])).toBe(0);
    expect(revisitsSinceProgress([byItself, forNewVersion(), byItself])).toBe(2);
    expect(revisitsSinceProgress([byItself, forNewVersion(OWNER), byItself])).toBe(2);
  });

  it("neither grow nor start over when it is tried again after a stop from outside", () => {
    expect(revisitsSinceProgress([asOutsideTry()])).toBe(0);
    expect(revisitsSinceProgress([byItself, asOutsideTry(), byItself])).toBe(2);
    expect(eventsSinceProgress([byItself, asOutsideTry(OWNER)])).toEqual([byItself, asOutsideTry(OWNER)]);
  });

  it.each([
    { takeUp: "for a new version", takenUp: forNewVersion },
    { takeUp: "after a stop from outside", takenUp: asOutsideTry },
  ])(
    "are the same with a take-up $takeUp anywhere among the events as without it, whoever sent it",
    async ({ takenUp }) => {
      await fc.assert(
        fc.property(histories, actor, histories, (before, by, after) => {
          expect(revisitsSinceProgress([...before, takenUp(by), ...after])).toBe(
            revisitsSinceProgress([...before, ...after]),
          );
        }),
      );
    },
  );

  it("count the ones for a failure of its own after it was taken up twice from a park as after_ended", () => {
    const waitedTwice = [parkedAfterEnded, byItself, parkedAfterEnded, byItself];
    const failed = parkedFor("effect_failed");
    expect(revisitsSinceProgress([...waitedTwice, failed])).toBe(0);
    expect(revisitsSinceProgress([...waitedTwice, failed, byItself, failed])).toBe(1);
  });

  it("start over when its owner takes it up from a park as after_ended", () => {
    const failed = parkedFor("effect_failed");
    const byOwner = happened("StreamResumed", OWNER);
    expect(revisitsSinceProgress([failed, byItself, parkedAfterEnded, byOwner])).toBe(0);
  });

  it("are never more than the times boros took it up by itself", async () => {
    await fc.assert(
      fc.property(histories, (history) => {
        expect(revisitsSinceProgress(history)).toBeLessThanOrEqual(resumesByItself(history));
      }),
    );
  });

  it("are none right after the stream made progress", async () => {
    const progress = fc.oneof(
      fc.constantFrom(...PROGRESS).map((type) => happened(type)),
      fc.constant(happened("StreamResumed", OWNER)),
    );
    await fc.assert(
      fc.property(histories, progress, (history, moved) => {
        expect(revisitsSinceProgress([...history, moved])).toBe(0);
      }),
    );
  });

  it("are the times boros took it up by itself after the last progress", async () => {
    await fc.assert(
      fc.property(histories, histories, (before, after) => {
        const stalled = after.filter(
          (event) =>
            !PROGRESS.some((type) => type === event.body.type) &&
            (event.body.type !== "StreamResumed" || event.meta.actor.kind === "system"),
        );
        expect(revisitsSinceProgress([...before, happened("StepSealed"), ...stalled])).toBe(
          resumesByItself(stalled),
        );
      }),
    );
  });
});

describe("the events of a stream since it last made progress", () => {
  const byOwner = happened("StreamResumed", OWNER);

  it.each([...PROGRESS.map((type) => happened(type)), byOwner])(
    "are the ones after $body.type, by $meta.actor.kind",
    (moved) => {
      const [before, after] = [parkedFor("could_not_run"), parkedFor("effect_failed")];
      expect(eventsSinceProgress([before, moved, before, moved, byItself, after])).toEqual([byItself, after]);
      expect(eventsSinceProgress([before, moved])).toEqual([]);
    },
  );

  it("are all of them when it never did", () => {
    const history = [...REPEATED.map((type) => happened(type)), parkedFor("could_not_run"), byItself];
    expect(eventsSinceProgress(history)).toEqual(history);
  });

  it("are the only ones that count the revisits", async () => {
    await fc.assert(
      fc.property(histories, (history) => {
        const resumes = resumesByItself(eventsSinceProgress(history));
        expect(revisitsSinceProgress(history)).toBe(resumes);
      }),
    );
  });
});
