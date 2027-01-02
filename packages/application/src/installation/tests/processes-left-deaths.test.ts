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
import {
  bodiesWithoutProcessesEnded,
  processesEndedIn,
  startsLostIn,
  workNamed,
} from "../../testing/processes-left.ts";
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

const EXIT_CODE_OF_THE_ENDED_JOB = 11;
const EXIT_CODE_OF_THE_SETUP = 13;
const EXIT_CODES_OF_THE_RUN = [14, 15];

const exitedWith = (exitCode: number) => ({ ending: { kind: "exit_code", exitCode } }) as const;

const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-the-packages"] }],
});

function worldThatADeadBorosLeft(): FakeWorld {
  const world = new FakeWorld();
  const { processesLeft } = world;
  const stray = workNamed("gates", stream, "round-that-goes-on");
  const ended = workNamed("run", stream, "run-that-ended");
  world.temporaryFolders.makeEmptyFor(ended.ref);
  world.left = [stray];
  const runsThatLostStarts = new Set<string>();
  processesLeft.loseStart(ended, exitedWith(EXIT_CODE_OF_THE_ENDED_JOB), LEFT_BY_AN_ENDED_JOB);
  processesLeft.leave(stray, LEFT_BY_THE_STRAY);
  world.onRun = ({ run }) => {
    const work = { kind: "run", ref: run } as const;
    processesLeft.leave(work, LEFT_BY_THE_RUN);
    if (!runsThatLostStarts.has(run.id))
      for (const code of EXIT_CODES_OF_THE_RUN) processesLeft.loseStart(work, exitedWith(code));
    runsThatLostStarts.add(run.id);
    return DONE;
  };
  world.onGate = ({ name }, _, { ref }) => {
    const isSetupOfRun = ref.id.endsWith("-setup");
    if (isSetupOfRun)
      processesLeft.loseStart({ kind: "gates", ref }, exitedWith(EXIT_CODE_OF_THE_SETUP), LEFT_BY_THE_SETUP);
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
  const lost = startsLostIn(history).map(({ work, ending }) => ({ work, ending }));
  return {
    ended: ended.toSorted((one, next) => one.count - next.count),
    lost: lost.toSorted((one, next) => JSON.stringify(one).localeCompare(JSON.stringify(next))),
    types: bodiesWithoutProcessesEnded(history)
      .map(({ type }) => type)
      .filter((type) => type !== "WorkStartLost"),
  };
}

const EVERY_START_ONCE = [
  { work: "run", count: LEFT_BY_AN_ENDED_JOB },
  { work: "gates", count: LEFT_BY_THE_STRAY },
  { work: "gates", count: LEFT_BY_THE_SETUP },
  { work: "run", count: LEFT_BY_THE_RUN },
  { work: "gates", count: LEFT_BY_THE_GATES },
];

const EVERY_LOSS_ONCE = [
  { work: "gates", ...exitedWith(EXIT_CODE_OF_THE_SETUP) },
  { work: "run", ...exitedWith(EXIT_CODE_OF_THE_ENDED_JOB) },
  ...EXIT_CODES_OF_THE_RUN.map((code) => ({ work: "run", ...exitedWith(code) })),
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

const WHOLE_LIFE = { ended: EVERY_START_ONCE, lost: EVERY_LOSS_ONCE, types: TYPES_OF_A_LIFE };

describe("the process dying while boros ends what jobs left as it starts, and while it tells what its own work left", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication(await partsWithStreamPlanned());
    expect(await callsIn(app, startBoros)).toBe(CALLS);
    expect(await whatHistorySays(app)).toEqual(WHOLE_LIFE);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the stream ends as one that lived, told once of each start and of each loss, and no temporary folder of a run is left, also when boros starts a third time",
    async (death) => {
      const parts = await partsWithStreamPlanned();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([startBoros(dying.app), dying.died]);
      await dying.atRest();

      for (const start of ["second", "third"]) {
        const survivor = testApplication({ ...parts, ids: sequentialIds(start) });
        await startBoros(survivor);
        expect(await whatHistorySays(survivor)).toEqual(WHOLE_LIFE);
        expect(parts.world.temporaryFolders.listFolders()).toEqual([]);
      }
    },
  );
});
