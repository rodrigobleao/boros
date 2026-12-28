import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { runRequest } from "../../testing/runtime-contract.ts";

const asked = (access: unknown) =>
  RunRequestSchema.safeParse({ ...runRequest({ path: "/workspaces/stream-1" }), access });

describe("whether a run writes", () => {
  it.each(["read", "write"])("may be %s, and the request keeps it", (access) => {
    expect(asked(access).data?.access).toBe(access);
  });

  it("is refused when the request does not say, at the field that is missing", () => {
    const { access: _, ...silent } = runRequest({ path: "/workspaces/stream-1" });
    const parsed = RunRequestSchema.safeParse(silent);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([["access"]]);
  });

  it("is refused when it is given as nothing", () => {
    expect(asked(undefined).error?.issues.map((issue) => issue.path)).toEqual([["access"]]);
  });

  it.each(["", "Write", "execute"])("is refused when it is %j, which no run is", (access) => {
    expect(asked(access).success).toBe(false);
  });
});
