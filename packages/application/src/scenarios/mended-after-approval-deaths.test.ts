import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "../testing/deaths.ts";
import { type FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import {
  approveWhileFileEntersTrunk,
  PROJECT_WITH_LAST_MUTATION_GATE,
  refuseFirstPriceOnNewerTrunk,
  refusePricesAtLastGate,
} from "../testing/mended-after-approval.ts";
import { EVERY_CHANGE_IS_READ } from "../testing/newer-trunk.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import {
  changesReadIn,
  commitsAssessedIn,
  readingsIn,
  worldWhoseReviewsAnswer,
} from "../testing/settled-clash.ts";

const REVIEWER_RUN = 1;
const WORKSPACE_CLEARED = 1;
const COMPARED_WITH_APPROVED = 1;
const REBASED = 1;
const STREAM_PUT_ON_THE_TRUNK = 1;
const ROUND_FORGOTTEN = 1;
const COPY_WRITTEN = 1;
const GATES_RUN = 1;
const STEPS_LOOKED_UP = 1;
const CALLS_OF_A_REFUSAL_ASKED_AGAIN = 2 * CALLS_OF_A_LOCAL_ROUND;
const CALLS_OF_THE_LAST_ROUND = 2 * STREAM_PUT_ON_THE_TRUNK + ROUND_FORGOTTEN + COPY_WRITTEN + GATES_RUN;
const CALLS_OF_A_REVIEW = CALLS_OF_LOOKING_FOR_A_GUIDE + REVIEWER_RUN + WORKSPACE_CLEARED;
const CALLS_BEFORE_THE_APPROVAL = CALLS_OF_A_STEP + CALLS_OF_LOOKING_FOR_A_GUIDE;

const LIVES = [
  {
    refused: "its gates refused on a newer trunk",
    project: TEST_PROJECT,
    calls:
      CALLS_OF_A_STEP +
      CALLS_OF_A_REVIEW +
      REBASED +
      CALLS_OF_A_REFUSAL_ASKED_AGAIN +
      CALLS_OF_A_STEP +
      COMPARED_WITH_APPROVED +
      CALLS_OF_A_REVIEW +
      CALLS_FROM_THE_TRUNK_ON,
    createWorld: () => {
      const world = worldWhoseReviewsAnswer([approveWhileFileEntersTrunk]);
      refuseFirstPriceOnNewerTrunk(world);
      return world;
    },
  },
  {
    refused: "the mutation check refused as a last gate",
    project: PROJECT_WITH_LAST_MUTATION_GATE,
    calls:
      CALLS_OF_A_STEP +
      CALLS_OF_A_REVIEW +
      CALLS_OF_THE_LAST_ROUND +
      STEPS_LOOKED_UP +
      CALLS_OF_A_STEP +
      COMPARED_WITH_APPROVED +
      CALLS_OF_A_REVIEW +
      CALLS_OF_THE_LAST_ROUND +
      CALLS_FROM_THE_TRUNK_ON,
    createWorld: () => {
      const world = worldWhoseReviewsAnswer([]);
      refusePricesAtLastGate(world, [1]);
      return world;
    },
  },
];

type Life = (typeof LIVES)[number];

async function work(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

async function dieAndGoOn({ project }: Life, world: FakeWorld, death: Death, whileDead = () => {}) {
  const parts = { store: new MemoryStore(), world, project, policy: EVERY_CHANGE_IS_READ };
  const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
  await Promise.race([work(dying.app), dying.died]);
  await dying.atRest();
  whileDead();
  const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
  await runUntilIdle(survivor);
  return survivor;
}

async function expectChangeReadTwiceAndMerged(app: TestApplication): Promise<void> {
  expect((await statusOf(app, stream)).status).toBe("merged");
  expect(app.world.log.filter((line) => line.startsWith("merge"))).toEqual([`merge ${stream}`]);
  const types = (await historyOf(app, stream)).map(({ body }) => body.type);
  expect(types.filter((type) => type === "ReviewPassed")).toHaveLength(2);
  const [approved] = await commitsAssessedIn(app);
  expect(await changesReadIn(app)).toEqual([{ kind: "whole" }, { kind: "since_approval", approved }]);
  expect(readingsIn(app).at(-1)?.brief.opening).toContain(
    `A review approved it, as the commit ${approved}. It did not enter the trunk then,`,
  );
}

describe.each(LIVES)("the process dying in work on an approved change that $refused", (life) => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication({
      world: life.createWorld(),
      project: life.project,
      policy: EVERY_CHANGE_IS_READ,
    });
    expect(await callsIn(app, work)).toBe(life.calls);
  });

  const deaths = everyDeath(life.calls).filter(({ atCall }) => atCall > CALLS_BEFORE_THE_APPROVAL);

  it.each(deaths)(
    "at call $atCall, $moment it took effect: the change enters once, and no review is paid twice",
    async (death) => {
      const survivor = await dieAndGoOn(life, life.createWorld(), death);

      await expectChangeReadTwiceAndMerged(survivor);
      expect(readingsIn(survivor)).toHaveLength(2);
    },
  );

  it.each(deaths)(
    "at call $atCall, $moment it took effect, with a runtime that forgot its runs and a trunk that moved: a review asked again is given the same brief",
    async (death) => {
      const world = life.createWorld();
      world.remembers = false;
      const survivor = await dieAndGoOn(life, world, death, () =>
        world.memory.repository.land("docs/news.md", "came while boros was dead\n"),
      );

      await expectChangeReadTwiceAndMerged(survivor);
      const briefs = new Map(readingsIn(survivor).map(({ run, brief }) => [run.id, brief]));
      expect(briefs.size).toBe(2);
      for (const { run, brief } of readingsIn(survivor)) expect(brief).toEqual(briefs.get(run.id));
    },
  );
});
