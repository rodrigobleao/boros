import { describe, expect, it } from "vitest";
import { callsIn } from "../../testing/deaths.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  BOTH_WAYS_TO_HOLD_GATES,
  leftByRehearsalsIn,
  NOTHING_LEFT,
  namesOfGatesIn,
  REHEARSED,
  REHEARSED_IN_CONTAINER,
} from "../../testing/rehearsals.ts";
import { letWorkSettle, until } from "../../testing/requests.ts";
import { rehearseTrunk } from "../rehearsal.ts";

const STOPPED = { kind: "stopped", cleaning: NOTHING_LEFT };

function orderToStop() {
  const { promise: told, resolve } = Promise.withResolvers<void>();
  return { told, tell: () => resolve() };
}

describe.each(BOTH_WAYS_TO_HOLD_GATES)("an order to stop a rehearsal $held", ({ project }) => {
  it("that came before it began makes it touch nothing", async () => {
    const calls = await callsIn(testApplication({ project }), async (counted) => {
      expect(await rehearseTrunk(counted, project, Promise.resolve())).toEqual({ kind: "not_begun" });
    });
    expect(calls).toBe(0);
  });
});

describe("a rehearsal that is told to stop", () => {
  it.each([
    { during: "its round", project: REHEARSED },
    { during: "the setup of a project with a container", project: REHEARSED_IN_CONTAINER },
  ])("during $during ends the command under way, begins no other and leaves nothing", async ({ project }) => {
    const app = testApplication({ project });
    const { world } = app;
    world.onGates = () => new Promise(() => {});
    const { told, tell } = orderToStop();
    const rehearsing = rehearseTrunk(app, project, told);
    await until(() => world.rounds.length === 1);
    expect(await world.list()).toHaveLength(1);

    tell();
    expect(await rehearsing).toEqual(STOPPED);
    expect(await world.list()).toEqual([]);
    expect(world.rounds).toHaveLength(1);
    expect(world.candidates.exported).toEqual([]);
    expect(await leftByRehearsalsIn(app)).toEqual([]);
  });

  it("while the evidence of a gate is gathered ends that too", async () => {
    const app = testApplication({ project: REHEARSED });
    const { world } = app;
    world.onGate = () => ({ kind: "refused", printed: "1 failed" });
    const forgetRound = world.forgetRound;
    const { told, tell } = orderToStop();
    world.evidenceOfFailedGate = () => {
      const { promise, reject } = Promise.withResolvers<undefined>();
      world.forgetRound = (ref) => {
        reject(new Error("The probe ended without saying how."));
        return forgetRound(ref);
      };
      tell();
      return promise;
    };

    expect(await rehearseTrunk(app, REHEARSED, told)).toEqual(STOPPED);
    expect(await leftByRehearsalsIn(app)).toEqual([]);
  });

  it("while it clears what an earlier one left makes no workspace, and clears that once", async () => {
    const app = testApplication({ project: REHEARSED });
    const { world } = app;
    const { forgetRound, discard } = world;
    const { told, tell } = orderToStop();
    const cleared: string[] = [];
    world.forgetRound = async (ref) => {
      tell();
      cleared.push(`round ${ref.stream}`);
      return forgetRound(ref);
    };
    world.discard = async (project, stream) => {
      cleared.push(`workspace ${stream}`);
      return discard(project, stream);
    };

    expect(await rehearseTrunk(app, REHEARSED, told)).toEqual(STOPPED);
    expect(world.opened).toEqual([]);
    expect(cleared.map((line) => line.split(" ", 1)[0])).toEqual(["round", "round", "workspace"]);
  });

  it("while an earlier one cannot be cleared says that it was stopped, and what is left", async () => {
    const app = testApplication({ project: REHEARSED });
    const { told, tell } = orderToStop();
    app.world.discard = async () => {
      tell();
      throw new Error("Another git holds its names.");
    };
    expect(await rehearseTrunk(app, REHEARSED, told)).toEqual({
      kind: "stopped",
      cleaning: { kind: "left_behind", why: "Another git holds its names." },
    });
  });

  it("while its workspace is made lets that end, runs nothing and gives the workspace back", async () => {
    const app = testApplication({ project: REHEARSED });
    const { world } = app;
    const { prepare } = world;
    const { told, tell } = orderToStop();
    world.prepare = async (...given) => {
      tell();
      return prepare(...given);
    };

    expect(await rehearseTrunk(app, REHEARSED, told)).toEqual(STOPPED);
    expect(world.opened).toHaveLength(1);
    expect(world.rounds).toEqual([]);
    expect(await leftByRehearsalsIn(app)).toEqual([]);
  });

  it("while the files for a container are copied runs no gate on them", async () => {
    const app = testApplication({ project: REHEARSED_IN_CONTAINER });
    const { world } = app;
    const copyTree = world.export;
    const { told, tell } = orderToStop();
    world.export = async (...given) => {
      tell();
      return copyTree(...given);
    };

    expect(await rehearseTrunk(app, REHEARSED_IN_CONTAINER, told)).toEqual(STOPPED);
    expect(world.rounds.map(namesOfGatesIn)).toEqual([["install"]]);
    expect(await leftByRehearsalsIn(app)).toEqual([]);
  });

  it("ends a round that starts its command only after it was forgotten, waits for that end and clears what it left", async () => {
    const app = testApplication({ project: REHEARSED });
    const { world } = app;
    const { told, tell } = orderToStop();
    const { forgetRound } = world;
    const forgotten = Promise.withResolvers<void>();
    let foundNoWorkspace = false;
    let hasEnded = false;
    world.runRound = async (request) => {
      world.forgetRound = async (ref) => {
        await forgetRound(ref);
        forgotten.resolve();
      };
      tell();
      await forgotten.promise;
      await until(() => world.memory.filesIn(request.workspace.path) === undefined);
      foundNoWorkspace = true;
      await letWorkSettle();
      hasEnded = true;
      return world.answered.walk(request, world.onGate);
    };

    expect(await rehearseTrunk(app, REHEARSED, told)).toEqual(STOPPED);
    expect([foundNoWorkspace, hasEnded]).toEqual([true, true]);
    expect(await leftByRehearsalsIn(app)).toEqual([]);
  });

  it("once its last command ended still answers what it found", async () => {
    const app = testApplication({ project: REHEARSED });
    const { world } = app;
    const { discard } = world;
    const { told, tell } = orderToStop();
    world.onGate = () => {
      world.discard = async (...given) => {
        tell();
        return discard(...given);
      };
      return { kind: "passed" };
    };
    expect(await rehearseTrunk(app, REHEARSED, told)).toEqual({ kind: "passed", cleaning: NOTHING_LEFT });
    expect(await leftByRehearsalsIn(app)).toEqual([]);
  });
});
