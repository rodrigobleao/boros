import { describe, expect, it } from "vitest";
import type { Application } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { workUntilTold } from "../../service/front.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP, CALLS_OF_STARTING_BOROS } from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { DONE } from "../../testing/endings.ts";
import { FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { bodiesWithoutProcessesEnded, processesEndedIn, workNamed } from "../../testing/processes-left.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";

const STRAY_STOPPED = 1;
const SETUP_OF_THE_RUN = 1;
const CALLS =
  STRAY_STOPPED + CALLS_OF_STARTING_BOROS + SETUP_OF_THE_RUN + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

const LEFT_BY_AN_ENDED_JOB = 1;
const LEFT_BY_THE_STRAY = 2;
const LEFT_BY_THE_SETUP = 3;
const LEFT_BY_THE_RUN = 4;
const LEFT_BY_THE_GATES = 5;

const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-the-packages"] }],
});

function worldThatADeadBorosLeft(): FakeWorld {
  const world = new FakeWorld();
  const { processesLeft } = world;
  const stray = workNamed("gates", stream, "round-that-goes-on");
  world.left = [stray];
  processesLeft.leave(workNamed("run", stream, "run-that-ended"), LEFT_BY_AN_ENDED_JOB);
  processesLeft.leave(stray, LEFT_BY_THE_STRAY);
  world.onRun = ({ run }) => {
    processesLeft.leave({ kind: "run", ref: run }, LEFT_BY_THE_RUN);
    return DONE;
  };
  world.onGate = ({ name }, _, { ref }) => {
    const isSetupOfRun = ref.id.endsWith("-setup");
    if (isSetupOfRun) processesLeft.leave({ kind: "gates", ref }, LEFT_BY_THE_SETUP);
    else if (name === "tests") processesLeft.leave({ kind: "gates", ref }, LEFT_BY_THE_GATES);
    return { kind: "passed" };
  };
  return world;
}

async function partsWithStreamPlanned() {
  const parts = { store: new MemoryStore(), world: worldThatADeadBorosLeft(), project };
  await plan(testApplication({ ...parts, ids: sequentialIds("asked") }), stream, oneStep);
  return parts;
}

const startBoros = (app: Application) => workUntilTold(app, { before: () => {}, wait: () => false });

async function whatHistorySays(app: TestApplication) {
  const history = await historyOf(app, stream);
  const ended = processesEndedIn(history).map(({ work, count }) => ({ work, count }));
  return {
    ended: ended.toSorted((one, next) => one.count - next.count),
    types: bodiesWithoutProcessesEnded(history).map(({ type }) => type),
  };
}

const EVERY_START_ONCE = [
  { work: "run", count: LEFT_BY_AN_ENDED_JOB },
  { work: "gates", count: LEFT_BY_THE_STRAY },
  { work: "gates", count: LEFT_BY_THE_SETUP },
  { work: "run", count: LEFT_BY_THE_RUN },
  { work: "gates", count: LEFT_BY_THE_GATES },
];

const TYPES_OF_A_LIFE = [
  "StreamPlanned",
  "RunStarted",
  "RunSucceeded",
  "GatesPassed",
  "StepSealed",
  "ChangeAssessed",
  "StreamMerged",
];

describe("the process dying while boros ends what jobs left as it starts, and while it tells what its own work left", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication(await partsWithStreamPlanned());
    expect(await callsIn(app, startBoros)).toBe(CALLS);
    expect(await whatHistorySays(app)).toEqual({ ended: EVERY_START_ONCE, types: TYPES_OF_A_LIFE });
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the stream ends as one that lived, told once of each start, also when boros starts a third time",
    async (death) => {
      const parts = await partsWithStreamPlanned();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([startBoros(dying.app), dying.died]);
      await dying.atRest();

      for (const start of ["second", "third"]) {
        const survivor = testApplication({ ...parts, ids: sequentialIds(start) });
        await startBoros(survivor);
        expect(await whatHistorySays(survivor)).toEqual({ ended: EVERY_START_ONCE, types: TYPES_OF_A_LIFE });
      }
    },
  );
});
