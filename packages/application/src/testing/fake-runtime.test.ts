import { FakeWorld } from "./fakes.ts";
import { describeAgentRuntime, runRequest } from "./runtime-contract.ts";

describeAgentRuntime("the world in memory", () => ({
  runtime: new FakeWorld(),
  request: (id) => runRequest({ path: "memory://stream-1", id }),
}));
