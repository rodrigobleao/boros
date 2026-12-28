import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_OF_A_STEP, CALLS_OF_LOOKING_FOR_A_GUIDE } from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { type Death, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const EVERY_CHANGE_IS_REVIEWED = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });
const CALL_THAT_STARTS_THE_REVIEWER = CALLS_OF_A_STEP + CALLS_OF_LOOKING_FOR_A_GUIDE + 1;
const CALL_THAT_CLEARS_AFTER_THE_REVIEW = CALL_THAT_STARTS_THE_REVIEWER + 1;

const finding = { path: "src/model.ts", problem: "The price is rounded too early.", evidence: "5.03" };

async function sealedCommits(app: TestApplication) {
  const events = (await historyOf(app, stream)).map((event) => event.body);
  return events.flatMap((event) => (event.type === "StepSealed" ? [event.commit] : []));
}

const reviewsIn = (world: FakeWorld) => world.log.filter((line) => line.startsWith("review"));

async function dieWhileReviewing(death: Death) {
  const store = new MemoryStore();
  const world = new FakeWorld();
  const parts = { store, world, policy: EVERY_CHANGE_IS_REVIEWED };
  const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
  await plan(dying.app, stream, oneStep);
  await Promise.race([runUntilIdle(dying.app), dying.died]);
  await dying.atRest();
  return { world, survivor: testApplication({ ...parts, ids: sequentialIds("second") }) };
}

describe("the commits that reviews read", () => {
  it("are kept once the stream is in the trunk: the one that a review rejected and the fix that another approved", async () => {
    const app = testApplication({ policy: EVERY_CHANGE_IS_REVIEWED });
    app.world.onReview = ({ attempt }) =>
      attempt === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const commits = await sealedCommits(app);
    expect(new Set(commits).size).toBe(2);
    expect(commits.map((commit) => app.world.memory.isReviewedKept(commit))).toEqual([true, true]);
  });

  it("are kept by the process that finds the report of a reviewer whose process died, and the review is not run again", async () => {
    const { world, survivor } = await dieWhileReviewing({
      atCall: CALL_THAT_STARTS_THE_REVIEWER,
      moment: "after",
    });
    const [commit = world.trunk] = await sealedCommits(survivor);
    expect(reviewsIn(world)).toHaveLength(1);
    expect(world.memory.isReviewedKept(commit)).toBe(false);

    await runUntilIdle(survivor);
    expect(reviewsIn(world)).toHaveLength(1);
    expect(world.memory.isReviewedKept(commit)).toBe(true);
    const neverReadWithoutChecks = { kind: "asked", reading: 1 };
    expect(await statusOf(survivor, stream)).toEqual({
      status: "merged",
      commit,
      trunk: neverReadWithoutChecks,
    });
  });

  it("are kept before the stream is told what the review concluded", async () => {
    const { world, survivor } = await dieWhileReviewing({
      atCall: CALL_THAT_CLEARS_AFTER_THE_REVIEW,
      moment: "after",
    });
    const [commit = world.trunk] = await sealedCommits(survivor);

    expect((await statusOf(survivor, stream)).status).toBe("reviewing");
    expect(world.memory.isReviewedKept(commit)).toBe(true);
  });

  it("park the stream with the reason when they cannot be kept, and it does not enter the trunk", async () => {
    const world = new FakeWorld();
    const trunkBefore = world.trunk;
    world.clearAndKeepReviewed = async () => {
      throw new Error("git update-ref failed: No space left on device");
    };
    const policy = PolicySchema.parse({ ...EVERY_CHANGE_IS_REVIEWED, effectTries: { firstPauseSeconds: 0 } });
    const app = testApplication({ world, policy });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      detail: expect.stringContaining("git update-ref failed: No space left on device"),
    });
    expect(world.trunk).toBe(trunkBefore);
  });
});
