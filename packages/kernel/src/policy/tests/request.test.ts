import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assess, type Change, isAtLeast, type Tier, TierSchema } from "../../plan/risk.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import type { StreamEvent } from "../../state/events.ts";
import type { StreamState } from "../../state/state.ts";
import { plan, policy, startConditions, TEST_POLICY } from "../../testing/arbitraries.ts";
import { approved, letsIn, reviewing, told } from "../../testing/telling.ts";
import { CHANGES, walk } from "../../testing/walk.ts";
import { policyOfOwnWork } from "../own-work.ts";
import { type Policy, PolicySchema } from "../policy.ts";
import { policyOfStream } from "../request.ts";

const tier = fc.constantFrom(...TierSchema.options);
const named = fc.option(tier, { nil: undefined });
const change = fc.constantFrom(...CHANGES);
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const [, , manifest, secret, , , fewerTests, guide] = CHANGES;

/**
 * A policy of the owner in which what judges a change asks for any tiers, and the lists of what does
 * are fixed at the default ones, which name the manifest, the guide for agents and the tests.
 */
const withDefaultJudgeLists = policy.map((owner) => {
  const { tier: checks, testsTier } = owner.risk.judges;
  return PolicySchema.parse({ ...owner, risk: { ...owner.risk, judges: { tier: checks, testsTier } } });
});

/** Where the change of a stream of one step ends once it is committed and, when it is read, approved. */
function ending(limits: Policy, changed: Change | undefined): StreamState {
  const assessed = reviewing(limits, changed);
  return assessed.status === "reviewing" ? told(limits, assessed, approved).after : assessed;
}

/** What a stream says once its change ended above what its request lets in, given the way to let it in. */
function parkedAbove(held: Policy, changed: Change, way: string) {
  const { tier, because } = assess(changed, held.risk);
  const detail = `The change is ${tier}, above the ${held.risk.autonomy} that this request lets into the trunk by itself. ${because} ${way}`;
  return { status: "parked", reason: "needs_authorization", detail };
}

/** The highest tier that work boros asked of itself enters the trunk on, by the decision that holds it tighter. */
const CAP_OF_OWN_WORK: Tier = "T2";

const TOWARDS_THE_TRUNK = ["integrating", "reverifying", "merged"];

/** Whether the change is above the cap, and nobody let it in, after an event. */
function aboveTheCap(held: boolean, event: StreamEvent): boolean {
  if (event.type === "ChangeAssessed") return !isAtLeast(CAP_OF_OWN_WORK, event.tier);
  return letsIn(event) ? false : held;
}

describe("the policy that one stream is held to", () => {
  it("is the policy of the owner with the tier that the request names, lower or higher, and nothing else changed", () => {
    for (const autonomy of TierSchema.options) {
      expect(policyOfStream(TEST_POLICY, { own: false, autonomy })).toStrictEqual({
        ...TEST_POLICY,
        risk: { ...TEST_POLICY.risk, autonomy },
      });
    }
  });

  it("is the policy of the owner as it is when the request names no tier", async () => {
    await fc.assert(
      fc.property(policy, (owner) => {
        expect(policyOfStream(owner, { own: false, autonomy: undefined })).toStrictEqual(owner);
      }),
    );
  });

  it("is the policy of work that boros asked of itself, marked as such, for such work, whatever tier is named", async () => {
    await fc.assert(
      fc.property(policy, named, (owner, autonomy) => {
        const held = policyOfStream(owner, { own: true, autonomy });
        expect(held).toStrictEqual({ ...policyOfOwnWork(owner), own: true });
      }),
    );
  });

  it("passes on the conditions of a start as given, whoever opened the stream, and changes nothing else for them", async () => {
    await fc.assert(
      fc.property(policy, fc.boolean(), named, startConditions, (owner, own, autonomy, conditions) => {
        const held = policyOfStream(owner, { own, autonomy }, conditions);
        const without = policyOfStream(owner, { own, autonomy });
        expect(held).toStrictEqual({ ...without, startConditions: conditions });
      }),
    );
  });

  it("passes on the merged streams as given, whoever opened the stream, and changes nothing else for them", async () => {
    const merged = [{ steps: 2, costMicroUsd: 3_000_000 }];
    await fc.assert(
      fc.property(policy, fc.boolean(), named, startConditions, (owner, own, autonomy, conditions) => {
        const opening = { own, autonomy };
        const without = policyOfStream(owner, opening, conditions);
        expect(policyOfStream(owner, opening, conditions, merged)).toStrictEqual({
          ...without,
          mergedStreams: merged,
        });
        expect(policyOfStream(owner, opening, undefined, [])).toStrictEqual({
          ...policyOfStream(owner, opening),
          mergedStreams: [],
        });
      }),
    );
  });

  it("passes on the name of the stream and the ones in use as given, whoever opened it, and changes nothing else for them", async () => {
    const ownStream = StreamIdSchema.parse("sell-books");
    const streamNames = { ownStream, existingStreams: new Set([ownStream]) };
    await fc.assert(
      fc.property(policy, fc.boolean(), named, startConditions, (owner, own, autonomy, conditions) => {
        const opening = { own, autonomy };
        const without = policyOfStream(owner, opening, conditions, []);
        const held = policyOfStream(owner, opening, conditions, [], streamNames);
        expect(held).toStrictEqual({ ...without, streamNames });
      }),
    );
  });
});

describe("the change of a request that names up to which tier it enters the trunk by itself", () => {
  it("enters by itself exactly when its tier is at most the one named, whatever the policy says", async () => {
    await fc.assert(
      fc.property(policy, tier, change, (owner, autonomy, changed) => {
        const assessed = assess(changed, owner.risk).tier;
        const end = ending(policyOfStream(owner, { own: false, autonomy }), changed);
        if (isAtLeast(autonomy, assessed)) expect(end.status).toBe("integrating");
        else expect(end).toMatchObject({ status: "parked", reason: "needs_authorization" });
      }),
    );
  });

  it("enters by itself exactly when its tier is at most the one of the policy, when the request names none", async () => {
    await fc.assert(
      fc.property(policy, change, (owner, changed) => {
        const assessed = assess(changed, owner.risk).tier;
        const end = ending(policyOfStream(owner, { own: false, autonomy: undefined }), changed);
        if (isAtLeast(owner.risk.autonomy, assessed)) expect(end.status).toBe("integrating");
        else expect(end).toMatchObject({ status: "parked", reason: "needs_authorization" });
      }),
    );
  });

  it("is read from the tier that the policy says, whatever tier the request names", async () => {
    await fc.assert(
      fc.property(policy, named, change, (owner, autonomy, changed) => {
        const assessed = assess(changed, owner.risk).tier;
        const first = reviewing(policyOfStream(owner, { own: false, autonomy }), changed);
        expect(first.status === "reviewing").toBe(isAtLeast(assessed, owner.review.fromTier));
      }),
    );
  });

  it("is raised to the tier of what judges it before it is compared with the tier named", async () => {
    await fc.assert(
      fc.property(
        withDefaultJudgeLists,
        tier,
        fc.constantFrom(manifest, fewerTests, guide),
        (owner, autonomy, touched) => {
          const { judges } = owner.risk;
          const asked = touched === fewerTests ? judges.testsTier : judges.tier;
          const end = ending(policyOfStream(owner, { own: false, autonomy }), touched);
          if (!isAtLeast(autonomy, asked)) expect(end.status).toBe("parked");
        },
      ),
    );
  });

  it("lets a secret in when the request names the highest tier, and holds text that nobody runs to the lowest", () => {
    const all = policyOfStream(TEST_POLICY, { own: false, autonomy: "T3" });
    expect(ending(all, secret).status).toBe("integrating");
    const none = policyOfStream(TEST_POLICY, { own: false, autonomy: "T0" });
    expect(ending(none, manifest)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(ending(TEST_POLICY, secret).status).toBe("parked");
    expect(ending(TEST_POLICY, manifest).status).toBe("integrating");
  });
});

describe("the change of a stream that boros opened for itself, whatever tier its request names", () => {
  it("never enters by itself above the cap of such work, nor above what the owner allows the rest", async () => {
    await fc.assert(
      fc.property(policy, named, change, (owner, autonomy, changed) => {
        const own = policyOfStream(owner, { own: true, autonomy });
        const assessed = assess(changed, own.risk).tier;
        const allowed = isAtLeast(CAP_OF_OWN_WORK, assessed) && isAtLeast(owner.risk.autonomy, assessed);
        const end = ending(own, changed);
        if (allowed) expect(end.status).toBe("integrating");
        else expect(end).toMatchObject({ status: "parked", reason: "needs_authorization" });
      }),
    );
  });

  it("never goes towards the trunk above that cap, whatever is asked of it and in whatever order, unless someone let that commit in", async () => {
    await fc.assert(
      fc.property(plan, policy, named, choices, (steps, owner, autonomy, picks) => {
        let held = false;
        for (const turn of walk(steps, policyOfStream(owner, { own: true, autonomy }), picks, true)) {
          held = turn.events.reduce(aboveTheCap, held);
          if (held) expect(TOWARDS_THE_TRUNK).not.toContain(turn.after.status);
        }
      }),
    );
  });
});

describe("the way into the trunk that a stream names when its change ended above what its request lets in", () => {
  it("is to ask again with the tier of the change, or to let this one in, when somebody asked for the work", async () => {
    await fc.assert(
      fc.property(policy, named, change, (owner, autonomy, changed) => {
        const held = policyOfStream(owner, { own: false, autonomy });
        const { tier } = assess(changed, held.risk);
        const end = ending(held, changed);
        const way = `Ask again with \`autonomy\` ${tier} to let it in, or let this one in with \`boros authorize\`.`;
        if (isAtLeast(held.risk.autonomy, tier)) expect(end.status).toBe("integrating");
        else expect(end).toMatchObject(parkedAbove(held, changed, way));
      }),
    );
  });

  it("is only to let this one in when boros asked the work of itself: nobody can ask for it again", async () => {
    await fc.assert(
      fc.property(policy, named, change, (owner, autonomy, changed) => {
        const held = policyOfStream(owner, { own: true, autonomy });
        const { tier } = assess(changed, held.risk);
        const end = ending(held, changed);
        const way = "Let this one in with `boros authorize`.";
        if (isAtLeast(held.risk.autonomy, tier)) expect(end.status).toBe("integrating");
        else expect(end).toMatchObject(parkedAbove(held, changed, way));
      }),
    );
  });
});
