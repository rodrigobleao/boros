import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { handClock } from "../testing/clocks.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { losesStarts, openingsOfRuns, type WayToLose, worldWhoseStarts } from "../testing/lost-runs.ts";
import { runsOfSteps } from "../testing/newer-trunk.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { startsLostIn } from "../testing/processes-left.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, twoSteps } from "../testing/requests.ts";

const CUT_SHORT = "cut short";
const STARTS_AGAIN = "This folder is as it was before the step, and you start the step again.";

async function carryPastParkings(
  made: Parameters<typeof testApplication>[0],
  parkings: number,
  steps = oneStep,
): Promise<TestApplication> {
  const clock = handClock();
  const app = testApplication({ ...made, clock });
  await plan(app, stream, steps);
  await runPastPauses(app, clock);
  for (let parked = 0; parked < parkings; parked += 1) {
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    await tell(app, stream, { type: "ResumeStream" });
    await runPastPauses(app, clock);
  }
  expect((await statusOf(app, stream)).status).toBe("merged");
  return app;
}

const reopened = "reopen stream-1";
const prepared = "prepare stream-1";

describe("a run of a step whose job was lost", () => {
  it("goes on in its folder after the first and the second loss, and is told that the work there was cut short", async () => {
    const { world, foundHalfDone } = losesStarts([1, 2]);
    const app = await carryPastParkings({ world }, 0);

    expect(world.opened).toEqual([prepared, reopened, reopened]);
    expect(foundHalfDone).toEqual([undefined, "left by start 1\n", "left by start 2\n"]);
    const [first, second, third] = openingsOfRuns(app);
    expect(first).not.toContain(CUT_SHORT);
    expect(second).toContain("An earlier run of this step was cut short");
    expect(third).toBe(second);
    expect(runsOfSteps(app).map(({ attempt }) => attempt)).toEqual([1, 1, 1]);
  });

  it("starts clean after the third loss, in a run asked for again, and goes on after the fourth", async () => {
    const { world, foundHalfDone } = losesStarts([1, 2, 3, 4]);
    const app = await carryPastParkings({ world }, 1);

    expect(foundHalfDone).toEqual([
      undefined,
      "left by start 1\n",
      "left by start 2\n",
      undefined,
      "left by start 4\n",
    ]);
    expect(world.opened).toEqual([prepared, reopened, reopened, reopened, prepared, reopened]);
    const runs = runsOfSteps(app);
    expect(new Set(runs.slice(0, 3).map(({ run }) => run.id)).size).toBe(1);
    expect(runs[3]?.run.id).not.toBe(runs[0]?.run.id);
    expect(runs.map(({ attempt }) => attempt)).toEqual([1, 1, 1, 1, 1]);
    const openings = openingsOfRuns(app);
    expect(openings[3]).toContain(STARTS_AGAIN);
    expect(openings[3]).not.toContain("Part of the work may be in this folder");
    expect(openings[4]).toContain("An earlier run of this step was cut short");
  });

  it("starts clean again after three more losses, and not before", async () => {
    const { world, foundHalfDone } = losesStarts([1, 2, 3, 4, 5, 6]);
    await carryPastParkings({ world }, 2);

    expect(foundHalfDone.map((found) => found === undefined)).toEqual([
      true,
      false,
      false,
      true,
      false,
      false,
      true,
    ]);
  });

  it("starts clean within one effect when all three losses are in its folder", async () => {
    const { world, foundHalfDone } = worldWhoseStarts(({ start, losesIt }) => {
      if (start === 1) losesIt("killed", "killed", "killed");
      return start === 2 ? losesIt("killed") : undefined;
    });
    const app = await carryPastParkings({ world }, 0);

    expect(foundHalfDone).toEqual([undefined, undefined, "left by start 2\n"]);
    expect(world.opened).toEqual([prepared, reopened, prepared, reopened]);
    expect(new Set(runsOfSteps(app).map(({ run }) => run.id)).size).toBe(1);
  });

  it("goes on after any number of starts that boros itself ended, and counts none of them", async () => {
    const { world, foundHalfDone } = losesStarts([1, 2, 3, 4], "ended_by_boros");
    const app = await carryPastParkings({ world }, 1);

    expect(foundHalfDone).toEqual([undefined, 1, 2, 3, 4].map((n) => n && `left by start ${n}\n`));
    expect(world.opened).not.toContain("replant stream-1");
    expect(world.opened.filter((order) => order === prepared)).toHaveLength(1);
    expect(openingsOfRuns(app)[4]).toContain("An earlier run of this step was cut short");
  });

  it("starts clean at the third loss that counts, with a start ended by boros among them", async () => {
    const ways: WayToLose[] = ["killed", "ended_by_boros", "killed", "killed"];
    const { world, foundHalfDone } = worldWhoseStarts(({ start, losesIt }) => {
      const way = ways[start - 1];
      return way && losesIt(way);
    });
    await carryPastParkings({ world }, 1);

    expect(foundHalfDone).toEqual([
      undefined,
      "left by start 1\n",
      "left by start 2\n",
      "left by start 3\n",
      undefined,
    ]);
  });

  it("is opened as one that never started when its failures left no start that was lost", async () => {
    const { world } = worldWhoseStarts(({ start, losesIt }) => (start < 3 ? losesIt() : undefined));
    const app = await carryPastParkings({ world }, 0);

    expect(world.opened).toEqual([prepared, prepared, prepared]);
    expect(openingsOfRuns(app).join()).not.toContain(CUT_SHORT);
    expect(startsLostIn(await historyOf(app, stream))).toEqual([]);
  });

  it("counts no loss of the step before it, which left a report", async () => {
    const { world, foundHalfDone } = losesStarts([1, 2, 4, 5]);
    await carryPastParkings({ world }, 0, twoSteps);

    expect(foundHalfDone[5]).toBe("left by start 5\n");
  });
});

const setup = [
  { name: "fetch", command: ["fetch-the-packages"] },
  { name: "install", command: ["install-the-packages"] },
];
const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, setup });

describe("the setup of a run of a step whose job was lost", () => {
  it("runs the setup again in the folder of a lost run, before its agent", async () => {
    const { world } = losesStarts([1, 2]);
    const order: string[] = [];
    world.onGate = ({ name }, _seen, { ref }) => {
      if (ref.id.endsWith("-setup")) order.push(`${name} after ${world.requests.length} starts`);
      return { kind: "passed" };
    };
    await carryPastParkings({ world, project }, 0);

    expect(order).toEqual(
      [0, 1, 2].flatMap((starts) => [`fetch after ${starts} starts`, `install after ${starts} starts`]),
    );
  });

  it("counts the losses before a setup that could not run, in the run that is asked for after it", async () => {
    const { world, foundHalfDone } = losesStarts([1, 2, 3]);
    let isBroken = true;
    world.onGate = ({ name }) => {
      if (name !== "install" || world.requests.length !== 2 || !isBroken) return { kind: "passed" };
      isBroken = false;
      return { kind: "refused", printed: "The registry did not answer." };
    };
    const clock = handClock();
    const app = testApplication({ world, project, clock });
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "could_not_run" });
    await tell(app, stream, { type: "ResumeStream" });
    await runPastPauses(app, clock);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(foundHalfDone[3]).toBeUndefined();
    expect(openingsOfRuns(app)[3]).toContain(STARTS_AGAIN);
  });

  it("goes on with the command that it was at when it was cut short in the middle, and repeats none before it", async () => {
    const { world, foundHalfDone } = losesStarts([1]);
    const ran: string[] = [];
    let isCutShort = false;
    world.onGate = ({ name }, _seen, { ref }) => {
      if (!ref.id.endsWith("-setup")) return { kind: "passed" };
      ran.push(name);
      if (name === "install" && world.requests.length === 1 && !isCutShort) {
        isCutShort = true;
        throw new Error("boros was killed");
      }
      return { kind: "passed" };
    };
    await carryPastParkings({ world, project }, 0);

    expect(ran).toEqual(["fetch", "install", "fetch", "install", "install"]);
    expect(foundHalfDone).toEqual([undefined, "left by start 1\n"]);
  });
});
