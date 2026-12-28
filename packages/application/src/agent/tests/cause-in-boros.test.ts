import { type Policy, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { DIAGNOSED, type FakeEnding } from "../../testing/endings.ts";
import { FakeWorld, NO_REPLAN_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { FILES_OF_EACH_BRIEF } from "../files-of-briefs.ts";

const TWO_ROUNDS_OF_REVIEW = PolicySchema.parse({
  ...NO_REPLAN_POLICY,
  review: { fromTier: "T0", maxRounds: 2 },
});
const DIAGNOSED_THEN_RESCUED = PolicySchema.parse({
  ...NO_REPLAN_POLICY,
  maxAttemptsPerStep: 1,
  routes: {
    ...NO_REPLAN_POLICY.routes,
    diagnose: { runtime: "fake", model: "the-diagnoser" },
    rescue: { runtime: "fake", model: "the-strongest" },
  },
});

const asksForDocComment = {
  path: "src/model.ts",
  problem: "The promise of the function is written nowhere.",
  evidence: "src/model.ts:12 has no doc comment.",
};
const GATE_FILE = "tools/verify/src/cli.ts";
const RULE_FILE = "tools/verify/src/checks/comments.ts";

const answered = (answer: object): FakeEnding => ({ kind: "answered", answer });
const GAVE_UP = answered({ status: "blocked", summary: "The gate refuses every file." });

async function parkOfStreamIn(world: FakeWorld, policy: Policy) {
  const app = testApplication({ world, policy });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const purposes = world.requests.map(({ purpose }) => purpose);
  return { purposes, park: (await historyOf(app, stream)).at(-1)?.body };
}

function worldWhereReviewsRefuse({ repair = {}, finding = {} }): FakeWorld {
  const world = new FakeWorld();
  world.onReview = () => ({ verdict: "reject", findings: [{ ...asksForDocComment, ...finding }] });
  world.onRun = () => {
    const isRepair = world.requests.some(({ purpose }) => purpose === "review");
    return answered({ status: "done", summary: "Did what could be done.", ...(isRepair ? repair : {}) });
  };
  return world;
}

function worldWhereRunsGiveUp(diagnosis: object): FakeWorld {
  const world = new FakeWorld();
  world.onRun = () => GAVE_UP;
  world.onDiagnose = () => ({ ...DIAGNOSED, ...diagnosis });
  return world;
}

const REVIEWED_TWICE = ["implement", "review", "implement", "review"];
const GIVEN_UP_TWICE_AND_ANALYZED = ["implement", "diagnose", "implement", "analyze"];

describe("a stream whose review refuses once more after a repair", () => {
  it("is parked with its cause in the rule that refuses what the review asks, when the run named that rule", async () => {
    const world = worldWhereReviewsRefuse({ repair: { partOfBoros: { kind: "rule", name: RULE_FILE } } });
    const { purposes, park } = await parkOfStreamIn(world, TWO_ROUNDS_OF_REVIEW);
    expect(purposes).toEqual(REVIEWED_TWICE);
    expect(park).toMatchObject({ type: "StreamParked", reason: "review_not_converging" });
    expect(park).toHaveProperty("causeLiesIn", {
      kind: "boros",
      part: { kind: "rule", name: RULE_FILE, paths: [RULE_FILE] },
    });
  });

  it("is parked with its cause in the brief that the review named, with every file of that brief", async () => {
    const world = worldWhereReviewsRefuse({ finding: { partOfBoros: { kind: "brief", name: "implement" } } });
    const { purposes, park } = await parkOfStreamIn(world, TWO_ROUNDS_OF_REVIEW);
    expect(purposes).toEqual(REVIEWED_TWICE);
    expect(park).toMatchObject({ type: "StreamParked", reason: "review_not_converging" });
    expect(park).toHaveProperty("causeLiesIn", {
      kind: "boros",
      part: { kind: "brief", name: "implement", paths: FILES_OF_EACH_BRIEF.implement },
    });
  });

  it("is parked with its cause in the work, when nobody named a part of boros", async () => {
    const { purposes, park } = await parkOfStreamIn(worldWhereReviewsRefuse({}), TWO_ROUNDS_OF_REVIEW);
    expect(purposes).toEqual(REVIEWED_TWICE);
    expect(park).toMatchObject({ type: "StreamParked", reason: "review_not_converging" });
    expect(park).toHaveProperty("causeLiesIn", { kind: "work" });
  });
});

describe("a stream whose tries end after a diagnosis, and whose analyst says to stop", () => {
  it("is parked with its cause in the gate that the diagnosis named", async () => {
    const world = worldWhereRunsGiveUp({ partOfBoros: { kind: "gate", name: GATE_FILE } });
    const { purposes, park } = await parkOfStreamIn(world, DIAGNOSED_THEN_RESCUED);
    expect(purposes).toEqual(GIVEN_UP_TWICE_AND_ANALYZED);
    expect(park).toMatchObject({ type: "StreamParked", reason: "attempts_exhausted" });
    expect(park).toHaveProperty("causeLiesIn", {
      kind: "boros",
      part: { kind: "gate", name: GATE_FILE, paths: [GATE_FILE] },
    });
  });

  it("is parked with its cause in the work, when nobody named a part of boros", async () => {
    const { purposes, park } = await parkOfStreamIn(worldWhereRunsGiveUp({}), DIAGNOSED_THEN_RESCUED);
    expect(purposes).toEqual(GIVEN_UP_TWICE_AND_ANALYZED);
    expect(park).toMatchObject({ type: "StreamParked", reason: "attempts_exhausted" });
    expect(park).toHaveProperty("causeLiesIn", { kind: "work" });
  });
});
