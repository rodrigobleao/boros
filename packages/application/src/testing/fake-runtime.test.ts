import { describe, expect, it } from "vitest";
import type { RunRequest } from "../agent/run-contract.ts";
import { DONE, type FakeEnding } from "./endings.ts";
import { FakeWorld } from "./fakes.ts";
import { letWorkSettle } from "./requests.ts";
import { describeAgentRuntime, type RuntimeUnderTest, runRequest } from "./runtime-contract.ts";

/** A world whose runtime cannot be started for the runs asked of it under these instructions. */
const UNOPENED = "Open a runtime that is not there.";
const OUTLAST_THE_HOLD_UP = "Go on until whoever waits is no longer held up.";

function worldWithRuntimes(): RuntimeUnderTest {
  const fake = new FakeWorld();
  const endOfHoldUp = Promise.withResolvers<FakeEnding>();
  fake.onRun = ({ instructions }) => {
    if (instructions === UNOPENED) return { kind: "postponed", why: "spawn claude ENOENT", unopened: true };
    return instructions === OUTLAST_THE_HOLD_UP ? endOfHoldUp.promise : DONE;
  };
  const request = (id: string, parts: Partial<RunRequest> = {}) =>
    runRequest({ path: "memory://stream-1", id, ...parts });
  return {
    runtime: fake,
    request: (id) => request(id),
    unopened: (id) => request(id, { instructions: UNOPENED }),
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
