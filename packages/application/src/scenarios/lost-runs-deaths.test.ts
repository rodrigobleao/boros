import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP } from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { type WayToLose, worldWhoseStarts } from "../testing/lost-runs.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { runsOfSteps } from "../testing/newer-trunk.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-the-packages"] }],
});

const SETUP_RUN = 1;
const CALLS_OF_A_LOST_START = 2 + SETUP_RUN;
const CALLS_THAT_GO_ON = CALLS_OF_A_LOST_START + SETUP_RUN + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_THAT_START_CLEAN = CALLS_THAT_GO_ON + 1;

const SESSION_OF_LOST_START = "session-of-start-1";

type LifeAfterLoss = {
  way: string;
  lost: WayToLose[];
  found: string | undefined;
  pickedUp: string | undefined;
  calls: number;
};

const LIVES: LifeAfterLoss[] = [
  {
    way: "goes on in its folder and its session",
    lost: ["killed"],
    found: "left by start 1\n",
    pickedUp: SESSION_OF_LOST_START,
    calls: CALLS_THAT_GO_ON,
  },
  {
    way: "starts clean",
    lost: ["killed", "killed", "killed"],
    found: undefined,
    pickedUp: undefined,
    calls: CALLS_THAT_START_CLEAN,
  },
];

function prepareLife(lost: readonly WayToLose[]) {
  const store = new MemoryStore();
  const clock = handClock();
  const { world, foundHalfDone } = worldWhoseStarts(({ start, losesIt }) =>
    start === 1 ? losesIt(...lost) : undefined,
  );
  world.sessionSaidIn = ({ session }) => session ?? `session-of-start-${world.requests.length}`;
  const made = { store, clock, world, project };
  const live = async (app: TestApplication) => {
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
  };
  return { made, foundHalfDone, live };
}

describe.each(LIVES)(
  "boros dying around a run that was lost and $way",
  ({ lost, found, pickedUp, calls }) => {
    it("dies at every call that the work makes: none is left out", async () => {
      const { made, live } = prepareLife(lost);
      expect(await callsIn(testApplication(made), live)).toBe(calls);
    });

    it.each(everyDeath(calls))(
      "at call $atCall, $moment it took effect: a new process ends it as one that lived",
      async (death) => {
        const { made, foundHalfDone, live } = prepareLife(lost);
        const dying = mortal(testApplication({ ...made, ids: sequentialIds("first") }), death);
        await Promise.race([live(dying.app), dying.died]);
        await dying.atRest();

        const survivor = testApplication({ ...made, ids: sequentialIds("second") });
        await live(survivor);

        expect((await statusOf(survivor, stream)).status).toBe("merged");
        expect(foundHalfDone).toEqual([undefined, found]);
        expect(runsOfSteps(survivor).map(({ session }) => session)).toEqual([undefined, pickedUp]);
        expect(runsOfSteps(survivor).map(({ attempt }) => attempt)).toEqual([1, 1]);
        const types = (await historyOf(survivor, stream)).map(({ body }) => body.type);
        expect(types.filter((type) => type === "StepSealed")).toHaveLength(1);
        expect(types.filter((type) => type === "WorkStartLost")).toHaveLength(lost.length);
      },
    );
  },
);
