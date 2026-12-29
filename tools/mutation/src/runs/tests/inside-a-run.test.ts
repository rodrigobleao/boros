import { describe, expect, it } from "vitest";
import { isInsideARun } from "../inside-a-run.ts";

describe("a run, told apart by its environment", () => {
  it("is a shell of Claude Code held in its sandbox", () => {
    expect(isInsideARun({ CLAUDECODE: "1", SANDBOX_RUNTIME: "1" })).toBe(true);
  });

  it("is not a command held in the sandbox by another program, such as a gate", () => {
    expect(isInsideARun({ SANDBOX_RUNTIME: "1" })).toBe(false);
  });

  it("is not a session of Claude Code outside the sandbox", () => {
    expect(isInsideARun({ CLAUDECODE: "1" })).toBe(false);
  });
});
