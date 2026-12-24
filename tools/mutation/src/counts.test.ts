import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { endAll, runTests } from "./tests.ts";

const copies: string[] = [];
afterAll(() => {
  for (const copy of copies) rmSync(copy, { recursive: true, force: true });
});

/** A copy of its own for each run: the count that one run leaves is in the way of the next. */
function makeCopyWithProgram(program: string, text: string): string {
  const copy = mkdtempSync(join(tmpdir(), "boros-counts-"));
  copies.push(copy);
  writeFileSync(join(copy, program), text);
  return copy;
}
afterEach(() => {
  vi.restoreAllMocks();
});

const LIMITS = { timeoutMs: 50_000, workers: 1 };

const RUNNER = { folder: "", program: "runner.mjs" };

/** A copy whose runner leaves at the path it is told a count made by `leave`, and ends badly. */
function copyWithRunnerThatLeaves(leave: string): string {
  return makeCopyWithProgram(
    RUNNER.program,
    [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'const told = process.argv.find((word) => word.startsWith("--outputFile.json="));',
      'const counts = told.slice("--outputFile.json=".length);',
      leave,
      "process.exitCode = 1;",
    ].join("\n"),
  );
}

function failureWithCode(code: string): Error {
  return Object.assign(new Error(`kill failed with ${code}`), { code });
}

describe("the count that a runner leaves", () => {
  it("failed when it counts a test file that failed", async () => {
    const copy = copyWithRunnerThatLeaves(
      "writeFileSync(counts, JSON.stringify({ numFailedTestSuites: 1 }));",
    );

    expect((await runTests(copy, ["a.test.ts"], LIMITS, RUNNER)).ending).toBe("failed");
  });

  it.each([
    ["counts none", "JSON.stringify({ numFailedTestSuites: 0 })"],
    ["counts something else", "JSON.stringify({ numFailedTests: 1 })"],
  ])("broke when it %s, since the runner ended badly with no test file that failed", async (_what, count) => {
    const copy = copyWithRunnerThatLeaves(`writeFileSync(counts, ${count});`);

    expect((await runTests(copy, ["a.test.ts"], LIMITS, RUNNER)).ending).toBe("broke");
  });

  it("broke when the count was cut short, as one that is not there", async () => {
    const copy = copyWithRunnerThatLeaves('writeFileSync(counts, "{ \\"numFailedTes");');

    expect((await runTests(copy, ["a.test.ts"], LIMITS, RUNNER)).ending).toBe("broke");
  });

  it("is a failure of the run when it is there and cannot be read, and is not taken for none", async () => {
    const copy = copyWithRunnerThatLeaves("mkdirSync(counts);");

    await expect(runTests(copy, ["a.test.ts"], LIMITS, RUNNER)).rejects.toThrow("EISDIR");
  });
});

describe("ending the runs under way", () => {
  it("leaves alone a run that is gone, and lets any other failure to end one go up", async () => {
    const copy = makeCopyWithProgram(RUNNER.program, "setInterval(() => {}, 1000);\n");
    const run = runTests(copy, ["a.test.ts"], LIMITS, RUNNER);

    vi.spyOn(process, "kill").mockImplementationOnce(() => {
      throw failureWithCode("ESRCH");
    });
    expect(endAll()).toBe(1);
    vi.spyOn(process, "kill").mockImplementationOnce(() => {
      throw failureWithCode("EPERM");
    });
    expect(() => endAll()).toThrow("kill failed with EPERM");
    vi.restoreAllMocks();
    expect(endAll()).toBe(1);
    expect((await run).ending).toBe("broke");
  });
});
