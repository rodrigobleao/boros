import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { CiRecord, failedTests } from "./ci-record";

const SHA = "a".repeat(40);

function record() {
  return new CiRecord(new Db(":memory:"), () => new Date("2026-12-08T10:00:00Z"));
}

const run = (runId: number, job: string, conclusion: string, tests: string[] = [], sha = SHA) => ({
  runId,
  job,
  sha,
  conclusion,
  failedTests: tests,
});

describe("the CI record", () => {
  it("stores every check run with its commit, conclusion and failed tests", () => {
    const ci = record();
    ci.record("app", "web", "APP-1", "feat/APP-1-x", [
      run(1, "lint", "success"),
      run(2, "test", "failure", ["src/a.test.ts > adds"]),
    ]);
    expect(ci.runs("app", "APP-1")).toEqual([
      {
        runId: 1,
        card: "APP-1",
        branch: "feat/APP-1-x",
        sha: SHA,
        job: "lint",
        conclusion: "success",
        failedTests: [],
      },
      {
        runId: 2,
        card: "APP-1",
        branch: "feat/APP-1-x",
        sha: SHA,
        job: "test",
        conclusion: "failure",
        failedTests: ["src/a.test.ts > adds"],
      },
    ]);
  });

  it("marks a job and its failed tests flaky when it passes on the commit it failed on", () => {
    const ci = record();
    ci.record("app", "web", "APP-1", "b", [run(1, "test", "failure", ["src/a.test.ts > adds"])]);
    expect(ci.record("app", "web", "APP-1", "b", [run(2, "test", "success")])).toEqual(["test"]);
    expect(ci.isFlakyJob("app", "web", "test")).toBe(true);
    expect(ci.isFlakyTest("app", "web", "src/a.test.ts > adds")).toBe(true);
    expect(ci.isFlakyJob("other", "web", "test")).toBe(false);
  });

  it("never marks flaky a test that fails on every run", () => {
    const ci = record();
    ci.record("app", "web", "APP-1", "b", [run(1, "test", "failure", ["src/a.test.ts > adds"])]);
    ci.record("app", "web", "APP-1", "b", [run(2, "test", "failure", ["src/a.test.ts > adds"])]);
    expect(ci.isFlakyJob("app", "web", "test")).toBe(false);
    expect(ci.isFlakyTest("app", "web", "src/a.test.ts > adds")).toBe(false);
  });

  it("does not call a job flaky when it passes only on another commit", () => {
    const ci = record();
    ci.record("app", "web", "APP-1", "b", [run(1, "test", "failure", ["t"])]);
    expect(ci.record("app", "web", "APP-1", "b", [run(2, "test", "success", [], "b".repeat(40))])).toEqual(
      [],
    );
    expect(ci.isFlakyJob("app", "web", "test")).toBe(false);
  });
});

describe("failed test names in a CI log", () => {
  it("reads vitest, jest, pytest, go and cargo failures, without timestamps or colours", () => {
    const log = [
      "2026-12-08T10:00:00.1234567Z \u001b[31m FAIL \u001b[39m src/a.test.ts > math > adds",
      "  ● Button › renders",
      "FAILED tests/test_api.py::test_login - AssertionError",
      "--- FAIL: TestParse (0.01s)",
      "test store::keeps ... FAILED",
      " ✓ src/b.test.ts > passes",
    ].join("\n");
    expect(failedTests(log)).toEqual([
      "src/a.test.ts > math > adds",
      "Button › renders",
      "tests/test_api.py::test_login",
      "TestParse",
      "store::keeps",
    ]);
  });

  it("finds none in a log without test failures", () => {
    expect(
      failedTests("error TS2322: Type 'x' is not assignable\nProcess completed with exit code 1."),
    ).toEqual([]);
  });
});
