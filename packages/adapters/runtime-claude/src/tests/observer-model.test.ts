import { describe, expect, it } from "vitest";
import { assistant, init, result } from "../testing/messages.ts";
import { reportOf } from "../testing/observe.ts";

describe("the model that answered a run of Claude Code", () => {
  const byOpus = assistant("Working on it.", undefined, "claude-opus-5-6");

  it.each([
    ["the last one that the agent spoke with", [assistant("Hello."), byOpus]],
    [
      "not the name Claude Code uses in place of the agent",
      [byOpus, assistant("Stop.", undefined, "<synthetic>")],
    ],
    ["not the one of a request that failed", [byOpus, assistant("API error", "overloaded")]],
    ["not a name that is empty", [byOpus, assistant("Done.", undefined, "")]],
    ["not a name too long for a report", [byOpus, assistant("Done.", undefined, "m".repeat(81))]],
  ])("is %s", (_, said) => {
    expect(reportOf([init, ...said, result()]).usage.model).toBe("claude-opus-5-6");
  });

  it("is said by a run that ended without a result", () => {
    expect(reportOf([init, byOpus]).usage.model).toBe("claude-opus-5-6");
  });

  it.each([
    ["no message of the agent", []],
    ["only words in place of the agent", [assistant("Stop.", undefined, "<synthetic>")]],
  ])("is left out of a session with %s", (_, said) => {
    expect(reportOf([init, ...said, result()]).usage).not.toHaveProperty("model");
  });
});
