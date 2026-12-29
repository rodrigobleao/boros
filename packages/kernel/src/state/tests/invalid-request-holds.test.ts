import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { holdsInForce, selectStartable } from "../../scheduling/schedule.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { openedWithIntentAlone } from "../../testing/invalid-requests.ts";
import { LADDER_LIMITS } from "../../testing/ladder-end.ts";
import { calledInvalid, effectsOfTurn, planned, reviewing, start, told } from "../../testing/telling.ts";
import { instantAt, usageAt } from "../../testing/walk.ts";

const invalidPlan = calledInvalid("ReportPlan");
const invalidRun = calledInvalid("ReportRun");
const _invalidDiagnosis = calledInvalid("ReportDiagnosis");
const _invalidAnalysis = calledInvalid("ReportAnalysis");
const invalidReview = calledInvalid("ReportReview");

describe("a hold that the stream knew before its request was called invalid", () => {
  const own = { runtime: "claude", model: "model-a" };
  const other = { runtime: "claude", model: "model-b" };
  const roled = { ...own, whileHeld: other };
  const until = instantAt(9);
  const heldOwn = { ...own, until, why: "out of quota" };
  const limits = PolicySchema.parse({
    ...LADDER_LIMITS,
    maxAttemptsPerStep: 2,
    routes: { implement: roled, plan: roled, diagnose: roled, review: roled },
  });
  const goWithHold = { type: "StartWork", held: [heldOwn] };
  const outOfQuota = (type: string) => ({
    type,
    ask: 0,
    outcome: { kind: "postponed", until, why: "out of quota", model: own.model },
    usage: usageAt(1),
  });

  it.each([
    ["a planning", openedWithIntentAlone(limits), "ReportPlan", invalidPlan],
    ["a run", planned(limits), "ReportRun", invalidRun],
  ])("is kept by %s, which starts again at once on the route that stood in", (_, waiting, type, invalid) => {
    const put = told(limits, waiting, start, outOfQuota(type), goWithHold, invalid).after;
    const snapshot = { id: StreamIdSchema.parse("held"), state: put };
    expect(holdsInForce([snapshot], instantAt(1))).toEqual([heldOwn]);
    expect(selectStartable([snapshot], limits, instantAt(1))).toEqual([snapshot.id]);
    const again = told(limits, put, { ...goWithHold, held: holdsInForce([snapshot], instantAt(1)) });
    expect(effectsOfTurn(again)).toMatchObject([{ route: other }]);
  });

  it("goes back to a run as the stream had it before that run started", () => {
    const held = told(limits, planned(limits), start, outOfQuota("ReportRun")).after;
    const put = told(limits, held, goWithHold, invalidRun).after;
    expect(put).toMatchObject({ status: "ready", hold: heldOwn, otherHolds: [] });
  });

  it("is kept by a review that stands on the other route, which is asked again there", () => {
    const moved = told(limits, reviewing(limits), outOfQuota("ReportReview")).after;
    expect(moved).toMatchObject({ reviewer: other, standsInFor: own, otherHolds: [heldOwn] });
    const again = told(limits, moved, invalidReview);
    expect(again.after).toMatchObject({ reviewer: other, standsInFor: own, otherHolds: [heldOwn] });
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "ReviewChange", route: other }]);
  });
});
