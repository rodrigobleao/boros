import { describe, expect, it } from "vitest";
import { parseScript } from "./script.ts";

function isScript(actions: unknown): boolean {
  return "script" in parseScript(JSON.stringify({ actions }));
}

describe("a script", () => {
  it("takes a script of 50 actions and refuses one of 51, which is no longer a handful written by hand", () => {
    const remove = { kind: "remove", path: "old.txt" };
    expect(isScript(Array.from({ length: 50 }, () => remove))).toBe(true);
    expect(isScript(Array.from({ length: 51 }, () => remove))).toBe(false);
  });

  it("takes a path of one character up to 300, and refuses an empty one and a longer one", () => {
    const removing = (path: string) => [{ kind: "remove", path }];
    expect(isScript(removing("a"))).toBe(true);
    expect(isScript(removing("a".repeat(300)))).toBe(true);
    expect(isScript(removing(""))).toBe(false);
    expect(isScript(removing("a".repeat(301)))).toBe(false);
  });

  it.each(["write", "append"])(
    "takes a content of 100000 characters to %s, and refuses a longer one",
    (kind) => {
      const putting = (content: string) => [{ kind, path: "notes.txt", content }];
      expect(isScript(putting("a".repeat(100_000)))).toBe(true);
      expect(isScript(putting("a".repeat(100_001)))).toBe(false);
    },
  );

  it("takes a wait of a minute, the longest a script may ask for, and refuses a longer one", () => {
    const waiting = (ms: number) => [{ kind: "wait", ms }];
    expect(isScript(waiting(0))).toBe(true);
    expect(isScript(waiting(60_000))).toBe(true);
    expect(isScript(waiting(60_001))).toBe(false);
    expect(isScript(waiting(-1))).toBe(false);
    expect(isScript(waiting(1.5))).toBe(false);
  });

  it("puts a run off for at most a minute, and for a whole number of milliseconds from zero", () => {
    const postponing = (ms: number) => [{ kind: "postpone", ms, marker: "come-back.marker" }];
    expect(isScript(postponing(0))).toBe(true);
    expect(isScript(postponing(60_000))).toBe(true);
    expect(isScript(postponing(60_001))).toBe(false);
    expect(isScript(postponing(-1))).toBe(false);
    expect(isScript(postponing(1.5))).toBe(false);
  });

  it("refuses a failure that gives no reason, or names an attempt that is not a whole number from one", () => {
    const failing = (why: string, untilAttempt?: number) => [{ kind: "fail", why, untilAttempt }];
    expect(isScript(failing("not yet"))).toBe(true);
    expect(isScript(failing("not yet", 1))).toBe(true);
    expect(isScript(failing(""))).toBe(false);
    expect(isScript(failing("not yet", 0))).toBe(false);
    expect(isScript(failing("not yet", 1.5))).toBe(false);
  });

  it("says, of instructions in JSON that are not a script, each thing that is wrong, one after the other", () => {
    const outside = { kind: "remove", path: "../escaped.txt" };
    expect(parseScript(JSON.stringify({ actions: [outside, outside] }))).toEqual({
      problem:
        "A script may only touch files inside the workspace. A script may only touch files inside the workspace.",
    });
  });
});
