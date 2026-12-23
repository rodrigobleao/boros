import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "./run-contract.ts";
import { runRequest } from "./testing/runtime-contract.ts";

const asked = (purpose: unknown) =>
  RunRequestSchema.safeParse({ ...runRequest({ path: "/workspaces/stream-1" }), purpose });

describe("what a run is for", () => {
  it.each(["plan", "implement", "review", "propose", "diagnose", "replan"])(
    "may be to %s, and the request says so",
    (purpose) => {
      expect(asked(purpose).data?.purpose).toBe(purpose);
    },
  );

  it("is to implement when the request does not say", () => {
    expect(asked(undefined).data?.purpose).toBe("implement");
  });

  it.each(["rewrite", "", "Plan"])("is refused when it is %j, which no run is for", (purpose) => {
    expect(asked(purpose).success).toBe(false);
  });
});
