import { FakeWorld } from "./fakes.ts";
import { describeAgentRuntime, runRequest } from "./runtime-contract.ts";

/** A world whose runtime cannot be started for the runs asked of it under these instructions. */
const UNOPENED = "Open a runtime that is not there.";

function world(): FakeWorld {
  const fake = new FakeWorld();
  fake.onRun = (request) =>
    request.instructions === UNOPENED
      ? { kind: "postponed", why: "spawn claude ENOENT", unopened: true }
      : { kind: "succeeded", summary: "done" };
  return fake;
}

describeAgentRuntime("the world in memory", () => ({
  runtime: world(),
  request: (id) => runRequest({ path: "memory://stream-1", id }),
  unopened: (id) => runRequest({ path: "memory://stream-1", id, instructions: UNOPENED }),
}));
