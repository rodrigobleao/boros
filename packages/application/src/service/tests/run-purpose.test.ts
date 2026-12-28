import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { runRequest } from "../../testing/runtime-contract.ts";

const asked = (purpose: unknown) =>
  RunRequestSchema.safeParse({ ...runRequest({ path: "/workspaces/stream-1" }), purpose });

describe("what a run is for", () => {
  it.each(["plan", "implement", "review", "propose", "diagnose", "replan", "analyze"])(
    "may be to %s, and the request says so",
    (purpose) => {
      expect(asked(purpose).data?.purpose).toBe(purpose);
    },
  );

  it("may be an interview that reads, and the request says so", () => {
    const interview = runRequest({ path: "/workspaces/stream-1", purpose: "interview", access: "read" });
    expect(RunRequestSchema.safeParse(interview).data).toEqual(interview);
  });

  it("is never an interview that writes: the refusal names the access, and what to ask instead", () => {
    const { data, error } = asked("interview");
    expect(data).toBeUndefined();
    expect(error?.issues.map(({ path, message }) => ({ path, message }))).toEqual([
      {
        path: ["access"],
        message: "An interview may not write: ask for it with the access `read`.",
      },
    ]);
  });

  it("is to implement when the request does not say", () => {
    expect(asked(undefined).data?.purpose).toBe("implement");
  });

  it.each(["rewrite", "", "Plan"])("is refused when it is %j, which no run is for", (purpose) => {
    expect(asked(purpose).success).toBe(false);
  });
});
