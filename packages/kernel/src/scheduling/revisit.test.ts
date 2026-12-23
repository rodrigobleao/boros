import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Actor } from "../envelope/actor.ts";
import { PolicySchema } from "../policy/policy.ts";
import { ActorIdSchema } from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";
import { actor, TEST_POLICY } from "../testing/arbitraries.ts";
import { ParkReasonSchema } from "../work/plan.ts";
import { type Happened, revisitAt, revisitsSinceProgress } from "./revisit.ts";

const at = InstantSchema.parse(5_000);
const PASSING = ["effect_failed", "planning_failed", "review_failed"] as const;
const reasons = fc.constantFrom(...ParkReasonSchema.options);
const policies = fc
  .record({ times: fc.integer({ min: 0, max: 5 }), afterMinutes: fc.integer({ min: 1, max: 1_440 }) })
  .map((revisit) => PolicySchema.parse({ ...TEST_POLICY, revisit }));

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
      fc.property(reasons, policies, fc.nat({ max: 9 }), (reason, policy, revisits) => {
        fc.pre(!PASSING.some((passing) => passing === reason));
        expect(revisitAt({ reason, at, revisits }, policy)).toBeUndefined();
      }),
    );
  });

  it("is taken up again only while the policy has turns left, and never before its wait", async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...PASSING), policies, fc.nat({ max: 9 }), (reason, policy, revisits) => {
        const due = revisitAt({ reason, at, revisits }, policy);
        if (revisits >= policy.revisit.times) expect(due).toBeUndefined();
        else expect(due).toBe(at + policy.revisit.afterMinutes * MS_PER_MINUTE);
      }),
    );
  });
});

const SYSTEM = { kind: "system" } as const;
const OWNER: Actor = { kind: "person", id: ActorIdSchema.parse("owner") };
const PROGRESS = ["StreamPlanned", "StreamReplanned", "StepSealed"] as const;
/** What a revisit repeats without moving the work, and what parks the stream again. */
const REPEATED = ["ChangeRecorded", "GatesPassed", "StreamRebased", "StreamParked", "RunStarted"] as const;

const happened = (type: Happened["body"]["type"], by: Actor = SYSTEM): Happened => ({
  body: { type },
  meta: { actor: by },
});
const byItself = happened("StreamResumed");
const events: fc.Arbitrary<Happened> = fc.oneof(
  fc.constant(byItself),
  actor.map((by) => happened("StreamResumed", by)),
  fc.constantFrom(...PROGRESS, ...REPEATED).map((type) => happened(type)),
);
const histories = fc.array(events, { maxLength: 30 });
const resumesByItself = (history: readonly Happened[]) =>
  history.filter((event) => event.body.type === "StreamResumed" && event.meta.actor.kind === "system").length;

describe("the revisits of a stream", () => {
  it("are the times boros took it up by itself, when it never made progress", () => {
    const parked = happened("StreamParked");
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
