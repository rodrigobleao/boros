import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { RunRequest } from "../agent/run-contract.ts";
import type { Work } from "../ports.ts";
import { DONE, type FakeEnding } from "./endings.ts";
import { FakeWorld } from "./fakes.ts";
import { letWorkSettle } from "./requests.ts";
import {
  describeAgentRuntime,
  type RuntimeUnderTest,
  runRequest,
  type TemporaryFolderFound,
} from "./runtime-contract.ts";
import { describeVendorRuntime, type VendorRuns } from "./vendor-runtime-contract.ts";

/** A world whose runtime cannot be started for the runs asked of it under these instructions. */
const UNOPENED = "Open a runtime that is not there.";
const NEVER_END = "Go on until boros ends the run.";
const OUTLAST_THE_HOLD_UP = "Go on until whoever waits is no longer held up.";

function worldWithRuntimes(): RuntimeUnderTest {
  const fake = new FakeWorld();
  const { temporaryFolders } = fake;
  const found = new Map<string, TemporaryFolderFound>();
  const endOfHoldUp = Promise.withResolvers<FakeEnding>();
  fake.onRun = ({ instructions, run }) => {
    if (instructions === UNOPENED) return { kind: "postponed", why: "spawn claude ENOENT", unopened: true };
    const path = temporaryFolders.folderOf(run);
    found.set(path, { path, names: z.array(z.string()).parse(temporaryFolders.namesIn(path)) });
    temporaryFolders.leaveFileIn(path, "left-by-run");
    if (instructions === NEVER_END) return new Promise(() => {});
    return instructions === OUTLAST_THE_HOLD_UP ? endOfHoldUp.promise : DONE;
  };
  const request = (id: string, parts: Partial<RunRequest> = {}) =>
    runRequest({ path: "memory://stream-1", id, ...parts });
  return {
    runtime: fake,
    request: (id) => request(id),
    unopened: (id) => request(id, { instructions: UNOPENED }),
    loseStart: async (asked, way) => {
      const work: Work = { kind: "run", ref: asked.run };
      if (way === "killed") {
        fake.processesLeft.loseStart(work, { ending: { kind: "signal", signal: "SIGKILL" } });
        return;
      }
      const ended = expect(fake.start({ ...asked, instructions: NEVER_END })).rejects.toThrow(
        "The run ended without a report.",
      );
      await fake.endForNow(work);
      await ended;
    },
    loseStartThatSaid: async (asked, sessions) => {
      const lost = new Error("The run ended without a report.");
      for (const session of sessions.length === 0 ? [undefined] : sessions) {
        fake.sessionSaidIn = () => session;
        fake.onRun = () => Promise.reject(lost);
        await expect(fake.start(asked)).rejects.toThrow(lost);
      }
    },
    temporaryFolderFoundThenUsedBy: (run) =>
      found.get(temporaryFolders.folderOf(run)) ?? { path: "", names: ["none was found"] },
    isTemporaryFolderThere: (path) => temporaryFolders.namesIn(path) !== undefined,
    waiterHeldUp: {
      runtimeOfBorosStartedAnew: fake,
      outlastingTheHoldUp: (id) => request(id, { instructions: OUTLAST_THE_HOLD_UP }),
      holdUpWhoeverWaits: async () => {
        await letWorkSettle();
        endOfHoldUp.resolve(DONE);
      },
      timesCarriedOut: ({ run }) => fake.requests.filter((asked) => asked.run.id === run.id).length,
    },
  };
}

describeAgentRuntime("the world in memory", worldWithRuntimes);

function worldAsRuntimeOfVendor(): VendorRuns {
  const request = runRequest({ path: "memory://stream-1" });
  const work: Work = { kind: "run", ref: request.run };
  const signal = { aborted: false };
  let world = new FakeWorld();
  const runIn = (onRun: FakeWorld["onRun"]) => {
    world = new FakeWorld();
    world.onRun = onRun;
    return { runtime: world, request };
  };
  const goOnUntilTold = () =>
    signal.aborted
      ? ({ kind: "failed", why: "The run was stopped." } as const)
      : new Promise<FakeEnding>(() => {});
  return {
    answered: () => runIn(() => DONE),
    lasting: () => runIn(goOnUntilTold),
    order: () => {
      signal.aborted = false;
      const abort = () => {
        signal.aborted = true;
        if (world.requests.length > 0) void world.stop(work);
      };
      return { signal, abort };
    },
    idOfSession: (session) => session,
  };
}

describeVendorRuntime("the world in memory", worldAsRuntimeOfVendor());

describe("the temporary folder of a run in the world in memory", () => {
  it.each([
    ["stopped", (fake: FakeWorld, work: Work) => fake.stop(work)],
    ["ended for now", (fake: FakeWorld, work: Work) => fake.endForNow(work)],
  ])("is there while the run goes on, and is gone once it was %s", async (_how, end) => {
    const fake = new FakeWorld();
    fake.onRun = () => new Promise(() => {});
    const request = runRequest({ path: "memory://stream-1" });
    const folder = fake.temporaryFolders.folderOf(request.run);
    const waited = fake.start(request).catch(String);
    expect(fake.temporaryFolders.namesIn(folder)).toEqual([]);

    await end(fake, { kind: "run", ref: request.run });
    expect(fake.temporaryFolders.namesIn(folder)).toBeUndefined();
    await waited;
  });
});

describe("an interview in the world in memory", () => {
  const path = "memory://shop";
  const interview = runRequest({ path, id: "interview-1-1", purpose: "interview", access: "read" });

  it("answers an empty object when no test says otherwise, names its run in the log and writes no file", async () => {
    const fake = new FakeWorld();
    expect((await fake.start(interview)).ending).toEqual({ kind: "answered", answer: {} });
    expect(fake.log).toEqual(["interview interview-1-1"]);
    expect(fake.memory.filesIn(path)).toBeUndefined();
  });

  it("answers what the test says of the request", async () => {
    const fake = new FakeWorld();
    fake.onInterview = ({ instructions }) => ({ heard: instructions });
    const { ending } = await fake.start({ ...interview, instructions: "Sell books." });
    expect(ending).toEqual({ kind: "answered", answer: { heard: "Sell books." } });
  });

  it("ends without an answer when the test says how", async () => {
    const fake = new FakeWorld();
    fake.onInterview = () => ({ kind: "failed", why: "the model crashed" });
    expect((await fake.start(interview)).ending).toEqual({ kind: "failed", why: "the model crashed" });
    expect(fake.log).toEqual(["interview interview-1-1"]);
  });

  it("is under way while its answer is held back, and ends with it when it is given", async () => {
    const fake = new FakeWorld();
    const answer = Promise.withResolvers<unknown>();
    fake.onInterview = () => answer.promise;
    const running = fake.start(interview);
    expect(await fake.list()).toEqual([{ kind: "run", ref: interview.run }]);

    answer.resolve({ heard: "later" });
    expect((await running).ending).toEqual({ kind: "answered", answer: { heard: "later" } });
    expect(await fake.list()).toEqual([]);
  });
});
