import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_PLANNING,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { open, statusOf, stream } from "../testing/requests.ts";
import { toldOfOneRun } from "../testing/run-times.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

/** The project of the tests, asking for the map that boros makes by itself. */
const mapped = ProjectConfigSchema.parse({ ...TEST_PROJECT, codeMap: "builtin" });

const HEADING =
  "A map of the project, made by a program from the files of this folder at this moment, so nothing in it is out of date. Start from it instead of listing the folder:";

/** What the planner of the test project is told, with what stands where a map would. */
function briefWith(map: readonly string[]): string {
  return [
    "You are planning a piece of work in this repository before anyone starts it. You may read and run anything here, and change nothing.",
    "What is wanted:\nSell books",
    "When a step is done, these checks of the project run on it, and every one has to pass:\n- tests: `run-the-tests`",
    ...map,
    "Use as few steps as the work has.",
    [
      "A stream holds 20 steps at most: a longer plan is refused, and work that needs more is more than one stream.",
      "A reviewer is shown a plan whole up to 20000 characters of instructions in all; in a longer one the longest steps lose their end, so put early in the instructions of a step whatever must hold in review.",
      "Whoever carries out a step is shown the request, as the goal of the whole work, and that step: not the other steps of the plan.",
    ].join("\n"),
    toldOfOneRun("30 minutes"),
    [
      "boros makes the branch, commits each step and merges the work into the trunk by itself.",
      "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.",
      "Whoever carries out a step can do none of this, so plan no step whose only work is one of these things.",
    ].join("\n"),
    "Answer with the steps, in the order they are carried out, and with what you took for granted where the request did not say.",
  ].join("\n\n");
}

/** Plans and delivers one request of a project, and answers the application it was done with and the troubles it told. */
async function delivered(project = mapped, onMap?: FakeWorld["onMap"]) {
  const troubles = new RecordedTroubles();
  const app = testApplication({ project, troubles });
  if (onMap) app.world.onMap = onMap;
  await open(app, stream);
  await runUntilIdle(app);
  return { ...app, told: troubles.told };
}

describe("a project that asks for a map", () => {
  it("has it given to its planner under a heading of its own, after the checks and before how to plan", async () => {
    const { world } = await delivered(mapped, () => "shop/ (files: 2, lines: 30)\n  model.ts 30: Book");

    expect(world.requests[0]?.purpose).toBe("plan");
    expect(world.requests[0]?.brief.opening).toBe(
      briefWith([`${HEADING}\nshop/ (files: 2, lines: 30)\n  model.ts 30: Book`]),
    );
  });

  it("has it made once, from the workspace that was made ready for the planner, within a size", async () => {
    const { world, told } = await delivered();

    expect(world.maps).toEqual([
      { project: mapped, workspace: { stream, path: "memory://stream-1" }, maxChars: 6_000 },
    ]);
    expect(world.opened[0]).toBe("prepare stream-1");
    expect(world.log.slice(0, 3)).toEqual(["map stream-1", "plan stream-1", "run stream-1 step 0 attempt 1"]);
    // A map that was made says that the trouble of the map of this project, if there was one, is over.
    expect(told).toEqual([{ about: "the map of the project shop", wrong: [] }]);
  });

  it("has it given to the planner alone: not to whoever carries out a step", async () => {
    const app = await delivered();

    const others = app.world.requests.filter((request) => request.purpose !== "plan");
    expect(others).toHaveLength(1);
    for (const request of others) expect(request.brief.opening).not.toContain("A map of the project");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has a map cut to the size that was asked when whoever made it gave more, and the cut is said", async () => {
    const { world } = await delivered(mapped, () => "m".repeat(6_001));
    expect(world.requests[0]?.brief.opening).toBe(briefWith([`${HEADING}\n${"m".repeat(5_994)} [cut]`]));

    const whole = await delivered(mapped, () => "m".repeat(6_000));
    expect(whole.world.requests[0]?.brief.opening).toBe(briefWith([`${HEADING}\n${"m".repeat(6_000)}`]));
  });

  it("has the map without the empty space around it", async () => {
    const { world } = await delivered(mapped, () => "\n  shop/ (files: 1, lines: 3)\n\n");
    expect(world.requests[0]?.brief.opening).toBe(briefWith([`${HEADING}\nshop/ (files: 1, lines: 3)`]));
  });
});

describe("a map that cannot be made", () => {
  it("stops nothing: the planner is told what it is told without a map, and the stream reaches the trunk", async () => {
    const app = await delivered(mapped, () => {
      throw new Error("git is not there");
    });

    expect(app.world.maps).toHaveLength(1);
    expect(app.world.log.filter((line) => line.startsWith("plan"))).toEqual(["plan stream-1"]);
    expect(app.world.requests[0]?.brief.opening).toBe(briefWith([]));
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is said as a trouble of the map of that project, with why", async () => {
    const { told } = await delivered(mapped, () => {
      throw new Error("git is not there");
    });

    expect(told).toEqual([
      {
        about: "the map of the project shop",
        wrong: [
          "the map of the project shop could not be made, and its planner goes without one: git is not there",
        ],
      },
    ]);
  });

  it("is said before the planner starts, whose session may last hours", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ project: mapped, troubles });
    app.world.onMap = () => {
      throw new Error("git is not there");
    };
    const toldBeforeEachSession: unknown[] = [];
    app.world.onSession = () => {
      toldBeforeEachSession.push(troubles.lastToldOf("the map of the project shop"));
      return undefined;
    };
    await open(app, stream);
    await runUntilIdle(app);
    expect(toldBeforeEachSession[0]).toHaveLength(1);
  });

  it.each([
    ["nothing", ""],
    ["only empty space", " \n\t\n"],
  ])("is also one that holds %s: the planner gets no heading with nothing under it", async (_what, map) => {
    const { world } = await delivered(mapped, () => map);
    expect(world.requests[0]?.brief.opening).toBe(briefWith([]));
  });
});

describe("a project that asks for no map", () => {
  it("has none made, and its planner is told what it was told before there were maps", async () => {
    const app = await delivered(TEST_PROJECT);

    expect(app.world.maps).toEqual([]);
    expect(app.told).toEqual([]);
    expect(app.world.log[0]).toBe("plan stream-1");
    expect(app.world.requests[0]?.brief.opening).toBe(briefWith([]));
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

const CALL_THAT_OPENS_THE_WORKSPACE = 1;
const CALL_THAT_ASKS_THE_PLANNER = CALL_THAT_OPENS_THE_WORKSPACE + CALLS_OF_LOOKING_FOR_A_GUIDE + 1;
const CALLS_WITH_A_MAP = CALLS_OF_A_PLANNING + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

/** A process that dies at a call, and the one that takes its place over the same store and the same world. */
async function diedAndSurvived(death: Death) {
  const store = new MemoryStore();
  const world = new FakeWorld();
  const first = testApplication({ store, world, project: mapped, ids: sequentialIds("first") });
  const dying = mortal(first, death);
  await open(dying.app, stream);
  await Promise.race([runUntilIdle(dying.app), dying.died]);
  await dying.atRest();

  const survivor = testApplication({ store, world, project: mapped, ids: sequentialIds("second") });
  await runUntilIdle(survivor);
  return { survivor, world };
}

describe("the process dying at any call, with a stream whose planner gets a map", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const calls = await callsIn(testApplication({ project: mapped }), async (app) => {
      await open(app, stream);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_WITH_A_MAP);
  });

  it.each(everyDeath(CALLS_WITH_A_MAP))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, planned once and with the map",
    async (death) => {
      const { survivor, world } = await diedAndSurvived(death);

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "asked", reading: 1 },
      });
      const plannings = world.requests.filter((request) => request.purpose === "plan");
      expect(plannings).toHaveLength(1);
      expect(plannings[0]?.brief.opening).toBe(briefWith([`${HEADING}\nThe project shop is one module.`]));
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );

  it.each([
    [
      "before the workspace of the planner was made ready",
      { atCall: CALL_THAT_OPENS_THE_WORKSPACE, moment: "before" },
      1,
    ],
    [
      "after the workspace was made ready and before the map was made",
      { atCall: CALL_THAT_OPENS_THE_WORKSPACE, moment: "after" },
      1,
    ],
    [
      "after the map was made and before the planner was asked",
      { atCall: CALL_THAT_ASKS_THE_PLANNER, moment: "before" },
      2,
    ],
    ["after the planner answered", { atCall: CALL_THAT_ASKS_THE_PLANNER, moment: "after" }, 1],
  ] as const)(
    "%s: the map is made again only when the planner still has to be asked",
    async (_when, death, made) => {
      const { world } = await diedAndSurvived(death);
      expect(world.maps).toHaveLength(made);
    },
  );
});
