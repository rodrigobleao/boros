import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunRequest } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { ScriptedRuntime } from "./scripted-runtime.ts";

const outside = mkdtempSync(join(tmpdir(), "boros-script-"));
afterAll(() => rmSync(outside, { recursive: true, force: true }));

const workspace = join(outside, "workspace");
const runtime = new ScriptedRuntime();

function request(actions: unknown, attempt = 1): RunRequest {
  return {
    workspace: { stream: StreamIdSchema.parse("stream-1"), path: workspace },
    step: 0,
    attempt,
    title: "A step",
    instructions: JSON.stringify({ actions }),
  };
}

describe("the scripted runtime", () => {
  it("writes and removes files inside the workspace, creating folders as needed", async () => {
    const outcome = await runtime.execute(
      request([
        { kind: "write", path: "src/books/model.txt", content: "a book" },
        { kind: "write", path: "old.txt", content: "to remove" },
        { kind: "remove", path: "old.txt" },
      ]),
    );
    expect(outcome).toEqual({ kind: "succeeded", summary: "Carried out 3 actions." });
    expect(readFileSync(join(workspace, "src/books/model.txt"), "utf8")).toBe("a book");
    expect(existsSync(join(workspace, "old.txt"))).toBe(false);
  });

  it.each(["../escaped.txt", "/tmp/absolute.txt", "src/../../escaped.txt", ".git/config"])(
    "refuses to touch %s, which is outside the workspace",
    async (path) => {
      const outcome = await runtime.execute(request([{ kind: "write", path, content: "x" }]));
      expect(outcome.kind).toBe("failed");
      expect(existsSync(join(outside, "escaped.txt"))).toBe(false);
    },
  );

  it("fails the run when the script says so, and stops there", async () => {
    const outcome = await runtime.execute(
      request([
        { kind: "fail", why: "the tests do not pass" },
        { kind: "write", path: "never.txt", content: "x" },
      ]),
    );
    expect(outcome).toEqual({ kind: "failed", why: "the tests do not pass" });
    expect(existsSync(join(workspace, "never.txt"))).toBe(false);
  });

  it("fails only the attempts before the one the script names", async () => {
    const actions = [{ kind: "fail", why: "not yet", untilAttempt: 2 }];
    expect((await runtime.execute(request(actions, 1))).kind).toBe("failed");
    expect((await runtime.execute(request(actions, 2))).kind).toBe("succeeded");
  });

  it("fails the run when the instructions are not a script", async () => {
    const outcome = await runtime.execute({ ...request([]), instructions: "Please add a book model." });
    expect(outcome).toEqual({ kind: "failed", why: "Not a script. The instructions are not JSON." });
  });
});
