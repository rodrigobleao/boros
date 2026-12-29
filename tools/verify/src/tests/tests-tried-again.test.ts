import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type FinishedTest,
  lineOfTestPassedOnRetry,
  TestsPassedOnRetryReporter,
} from "../tests-tried-again.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..");
const TEST_THAT_FAILS_ONCE = [
  "let tries = 0;",
  'describe("a flaky case", () => {',
  '  it("fails the first time", () => {',
  "    tries += 1;",
  "    expect(tries).toBe(2);",
  "  });",
  "});",
  "",
].join("\n");

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function runRepositoryTestsRetryingIn(root: string) {
  const vitest = join(REPOSITORY_ROOT, "node_modules", "vitest", "vitest.mjs");
  const config = join(REPOSITORY_ROOT, "vitest.forge.config.ts");
  const options = ["--config", config, "--root", root, "--globals", "--retry=1"];
  return spawnSync(process.execPath, [vitest, "run", ...options], {
    env: { PATH: process.env["PATH"] },
    encoding: "utf8",
  });
}

function finishedTest(fullName: string, flaky: boolean | undefined): FinishedTest {
  return {
    fullName,
    module: { relativeModuleId: "packages/cli/src/kill.test.ts" },
    diagnostic: () => (flaky === undefined ? undefined : { flaky }),
  };
}

describe("a test that passed only when the run tried it again", () => {
  it("is named in one fixed line, with its file and its whole name", () => {
    expect(lineOfTestPassedOnRetry(finishedTest("the stop command > ends the run", true))).toBe(
      "A test passed only when it was tried again: packages/cli/src/kill.test.ts > the stop command > ends the run",
    );
  });

  it("is the only one named: a test that passed at once, or that nothing is known of, is not", () => {
    expect(lineOfTestPassedOnRetry(finishedTest("passed at once", false))).toBeUndefined();
    expect(lineOfTestPassedOnRetry(finishedTest("not run", undefined))).toBeUndefined();
  });

  it("is printed by the reporter as each test ends, one line for each", () => {
    const printed: string[] = [];
    const reporter = new TestsPassedOnRetryReporter((line) => printed.push(line));

    reporter.onTestCaseResult(finishedTest("first", true));
    reporter.onTestCaseResult(finishedTest("second", false));
    reporter.onTestCaseResult(finishedTest("third", true));

    expect(printed).toEqual([
      "A test passed only when it was tried again: packages/cli/src/kill.test.ts > first",
      "A test passed only when it was tried again: packages/cli/src/kill.test.ts > third",
    ]);
  });

  it("is printed on the standard output, where the log of the forge reads it, when nothing else is named", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    new TestsPassedOnRetryReporter().onTestCaseResult(finishedTest("first", true));

    expect(write).toHaveBeenCalledWith(
      "A test passed only when it was tried again: packages/cli/src/kill.test.ts > first\n",
    );
  });

  it("is named in the output of a run of the tests of this repository that tries a test again", () => {
    const root = mkdtempSync(join(tmpdir(), "boros-verify-tried-again-"));
    roots.push(root);
    mkdirSync(join(root, "packages", "one", "src"), { recursive: true });
    writeFileSync(join(root, "packages", "one", "src", "once.test.ts"), TEST_THAT_FAILS_ONCE);

    const ran = runRepositoryTestsRetryingIn(root);

    expect(ran.status).toBe(0);
    expect(ran.stdout.split("\n")).toContain(
      "A test passed only when it was tried again: packages/one/src/once.test.ts > a flaky case > fails the first time",
    );
  });
});
