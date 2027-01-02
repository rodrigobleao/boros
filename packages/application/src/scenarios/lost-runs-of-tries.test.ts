import { type Policy, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handClock } from "../testing/clocks.ts";
import { type FakeWorld, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import {
  followUpsOfRuns,
  HALF_DONE,
  openingsOfRuns,
  type StartOfTest,
  type WayToLose,
  worldWhoseStarts,
} from "../testing/lost-runs.ts";
import {
  EVERY_CHANGE_IS_READ,
  FILE_THAT_ENTERED,
  letFileEnterTrunkOnce,
  priceRounded,
  refuseFirstReading,
  routeThatNeedsTheTrunk,
  runsOfSteps,
  TEXT_FROM_ELSEWHERE,
} from "../testing/newer-trunk.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { oneStep, open, plan, statusOf, stream, tell, twoSteps } from "../testing/requests.ts";

const MODEL = "src/model.ts";
const ENDPOINT = "src/endpoint.ts";
const FINDINGS = "src/books.ts:3 expected 2, got 3";
const AN_EARLIER_RUN_WAS_CUT_SHORT = "An earlier run of this step was cut short";
const ASKED_AGAIN =
  "You were cut short, and may not have heard what you were asked last. Part of the work may be in this folder: look at what changed before you go on. You were asked this:";
const PUT_ASIDE =
  "Earlier runs of this step were cut short before they left a report, and what they did was put aside.";
const CLASHED = "the trunk took other work that changed the same lines";
const [prepared, reopened, replanted] = ["prepare stream-1", "reopen stream-1", "replant stream-1"];

type Scenario = {
  readonly lost: readonly number[];
  readonly way?: WayToLose;
  readonly steps?: typeof oneStep;
  readonly policy?: Policy;
  readonly world?: (world: FakeWorld) => void;
  readonly onStart?: (start: StartOfTest, world: FakeWorld) => void;
};

async function carryOut({
  lost,
  way = "killed",
  steps = oneStep,
  policy = TEST_POLICY,
  world: shape,
  onStart,
}: Scenario) {
  const clock = handClock();
  const models: (string | undefined)[] = [];
  const openedFor: (string | undefined)[] = [];
  const { world, foundHalfDone } = worldWhoseStarts((start) => {
    const { request, write, losesIt } = start;
    openedFor.push(world.opened.at(-1));
    models.push(world.memory.read(request.workspace.path, MODEL));
    onStart?.(start, world);
    if (lost.includes(start.start)) losesIt(way);
    if (request.attempt === 1) write(request.step === 0 ? MODEL : ENDPOINT, `by start ${start.start}\n`);
    return undefined;
  });
  shape?.(world);
  const app = testApplication({ world, clock, policy });
  await plan(app, stream, steps);
  await runPastPauses(app, clock);
  while ((await statusOf(app, stream)).status === "parked") {
    expect(await statusOf(app, stream)).toMatchObject({ reason: "effect_failed" });
    await tell(app, stream, { type: "ResumeStream" });
    await runPastPauses(app, clock);
  }
  expect((await statusOf(app, stream)).status).toBe("merged");
  const sessions = runsOfSteps(app).map(({ session }) => session);
  return {
    app,
    world,
    foundHalfDone,
    models,
    openedFor,
    sessions,
    openings: openingsOfRuns(app),
    followUps: followUpsOfRuns(app),
  };
}

function refuseWhenRunsAre(count: number): (world: FakeWorld) => void {
  return (world) => {
    world.onGate = () =>
      runsOfSteps({ world }).length === count ? { kind: "refused", printed: FINDINGS } : { kind: "passed" };
  };
}

function clashOnce(world: FakeWorld): void {
  let offered = 0;
  world.onIntegrate = () => (offered++ === 0 ? { kind: "conflict" } : undefined);
}

describe("a lost run that answers a refusal", () => {
  it("goes on in its folder and its session, and both briefs tell the refusal and that it was cut short", async () => {
    const { world, sessions, openings, followUps, foundHalfDone, app } = await carryOut({
      lost: [2],
      world: refuseWhenRunsAre(1),
    });

    expect(world.opened).toEqual([prepared, reopened, reopened]);
    expect(foundHalfDone[2]).toBe("left by start 2\n");
    expect(sessions[1]).toBeDefined();
    expect(sessions[2]).toBe(sessions[1]);
    expect(openings[1]).not.toContain(AN_EARLIER_RUN_WAS_CUT_SHORT);
    expect(openings[2]).toContain(FINDINGS);
    expect(openings[2]).toContain(AN_EARLIER_RUN_WAS_CUT_SHORT);
    expect(followUps[1]).not.toContain(ASKED_AGAIN);
    expect(followUps[2]).toContain(ASKED_AGAIN);
    expect(followUps[2]).toContain(FINDINGS);
    expect(runsOfSteps(app).map(({ attempt }) => attempt)).toEqual([1, 2, 2]);
  });

  it("is told again what it was asked when it is asked for anew, after three starts that boros ended", async () => {
    const { sessions, openings, followUps, foundHalfDone } = await carryOut({
      lost: [2, 3, 4],
      way: "ended_by_boros",
      world: refuseWhenRunsAre(1),
    });

    expect(foundHalfDone[4]).toBe("left by start 4\n");
    expect(sessions[4]).toBe(sessions[1]);
    expect(openings[4]).toContain(AN_EARLIER_RUN_WAS_CUT_SHORT);
    expect(followUps[4]).toContain(ASKED_AGAIN);
    expect(followUps[4]).toContain(FINDINGS);
  });

  it("picks up no session at the clean start, and only the one of that start after it", async () => {
    const { world, sessions, openings, models, foundHalfDone } = await carryOut({
      lost: [2, 3, 4, 5],
      world: refuseWhenRunsAre(1),
    });

    expect(sessions.map((session) => session !== undefined)).toEqual([false, true, true, true, false, true]);
    expect(sessions[5]).not.toBe(sessions[1]);
    expect(world.opened).toEqual([prepared, reopened, reopened, reopened, reopened, prepared, reopened]);
    expect(models).toEqual([undefined, "by start 1\n", "by start 1\n", "by start 1\n", undefined, undefined]);
    expect(foundHalfDone[5]).toBe("left by start 5\n");
    expect(openings[4]).toContain(
      `${PUT_ASIDE} This folder is as it was before the step, and you start the step again.`,
    );
    expect(openings[4]).toContain(FINDINGS);
    expect(openings[5]).toContain(
      "What was done before was put aside, and the step was started again in a folder as it was before the step.",
    );
    expect(openings[5]).toContain(AN_EARLIER_RUN_WAS_CUT_SHORT);
  });

  it("starts clean from the work that was committed when a review refused it, and is told the findings", async () => {
    const { openedFor, openings, models, foundHalfDone } = await carryOut({
      lost: [2, 3, 4],
      policy: EVERY_CHANGE_IS_READ,
      world: (world) => refuseFirstReading(world, [priceRounded]),
    });

    expect(openedFor).toEqual([prepared, reopened, reopened, reopened, prepared]);
    expect(models[4]).toBe("by start 1\n");
    expect(foundHalfDone[4]).toBeUndefined();
    expect(openings[4]).toContain(
      `${PUT_ASIDE} This folder holds the work that was committed before them and nothing else, and you start the step again from there.`,
    );
    expect(openings[4]).toContain(priceRounded.problem);
  });
});

describe("a lost run whose work is put on a newer trunk", () => {
  it("is put on top of the trunk once when it answers a clash, and again only after three losses", async () => {
    const { world, openings, foundHalfDone, models } = await carryOut({
      lost: [2, 3, 4],
      world: clashOnce,
    });

    expect(world.opened).toEqual([prepared, replanted, reopened, reopened, reopened, replanted]);
    expect(foundHalfDone).toEqual([
      undefined,
      undefined,
      "left by start 2\n",
      "left by start 3\n",
      undefined,
    ]);
    expect(models[4]).toBe("by start 1\n");
    for (const told of [openings[2], openings[4]]) expect(told).toContain(CLASHED);
    expect(openings[2]).toContain(AN_EARLIER_RUN_WAS_CUT_SHORT);
    expect(openings[4]).toContain(
      `${PUT_ASIDE} This folder holds the work of this request as it was before them, and you start the step again from there.`,
    );
  });

  it("keeps the work of every step when the run answers a gate that refused the settled clash", async () => {
    const { world, models, openedFor } = await carryOut({
      lost: [4, 5, 6],
      steps: twoSteps,
      policy: PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 4 }),
      world: (world) => {
        clashOnce(world);
        refuseWhenRunsAre(3)(world);
      },
    });

    expect(openedFor).toEqual([prepared, prepared, replanted, reopened, reopened, reopened, replanted]);
    expect(models.slice(1)).toEqual(Array.from({ length: 6 }, () => "by start 1\n"));
    expect(world.memory.trunkFile(MODEL)).toBe("by start 1\n");
    expect(world.memory.trunkFile(ENDPOINT)).toBe("by start 2\n");
  });

  it("is put on a trunk that moved after its first start only when it starts clean", async () => {
    const entered: (string | undefined)[] = [];
    const { openedFor } = await carryOut({
      lost: [2, 3, 4],
      policy: EVERY_CHANGE_IS_READ,
      world: (world) => refuseFirstReading(world, [routeThatNeedsTheTrunk]),
      onStart: ({ start, request }, world) => {
        entered.push(world.memory.read(request.workspace.path, FILE_THAT_ENTERED));
        if (start === 2) letFileEnterTrunkOnce(world, FILE_THAT_ENTERED);
      },
    });

    expect(entered).toEqual([undefined, undefined, undefined, undefined, TEXT_FROM_ELSEWHERE]);
    expect(openedFor).toEqual([prepared, reopened, reopened, reopened, replanted]);
  });
});

describe("a lost run that had started the step again, and a lost session of another kind", () => {
  it("goes on in the folder of its clean start, and is told how the earlier tries failed", async () => {
    const strongest = { runtime: "fake", model: "strongest" };
    const { world, openings, foundHalfDone } = await carryOut({
      lost: [2],
      policy: PolicySchema.parse({
        ...TEST_POLICY,
        maxAttemptsPerStep: 1,
        routes: { ...TEST_POLICY.routes, rescue: strongest },
      }),
      world: refuseWhenRunsAre(1),
    });

    expect(world.opened).toEqual([prepared, prepared, reopened]);
    expect(foundHalfDone[2]).toBe("left by start 2\n");
    expect(openings[2]).toContain(FINDINGS);
    expect(openings[2]).toContain(AN_EARLIER_RUN_WAS_CUT_SHORT);
  });

  it("starts a lost planning again as before, and counts none of its losses for the run of a step", async () => {
    const clock = handClock();
    const { world, foundHalfDone } = worldWhoseStarts(() => undefined);
    const app = testApplication({ world, clock });
    const answer = world.onPlan;
    let plannings = 0;
    world.onPlan = (request) => {
      plannings += 1;
      if (plannings > 2) return answer(request);
      world.memory.write(request.workspace.path, HALF_DONE, "left by a planning\n");
      for (const _ of [1, 2, 3])
        world.processesLeft.loseStart({ kind: "run", ref: request.run }, { ending: { kind: "not_known" } });
      throw new Error("The run ended without a report.");
    };
    await open(app, stream);
    await runPastPauses(app, clock);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(plannings).toBe(3);
    expect(world.opened).not.toContain(reopened);
    expect(foundHalfDone).toEqual([undefined]);
    const briefs = world.requests.filter(({ purpose }) => purpose === "plan").map(({ brief }) => brief);
    expect(briefs[1]).toEqual(briefs[0]);
    expect(openingsOfRuns(app).join()).not.toContain("cut short");
  });
});
