import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { CiRecord, failedTests, testFile } from "./ci-record";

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
        startedAt: null,
        completedAt: null,
        durationMs: null,
      },
      {
        runId: 2,
        card: "APP-1",
        branch: "feat/APP-1-x",
        sha: SHA,
        job: "test",
        conclusion: "failure",
        failedTests: ["src/a.test.ts > adds"],
        startedAt: null,
        completedAt: null,
        durationMs: null,
      },
    ]);
  });

  it("stores when a job started and finished, and reads its duration; runs without them store null", () => {
    const ci = record();
    ci.record("app", "web", "APP-1", "b", [
      {
        ...run(1, "test", "success"),
        startedAt: "2026-12-08T09:00:00Z",
        completedAt: "2026-12-08T09:02:30Z",
      },
      run(2, "lint", "success"),
    ]);
    const [timed, untimed] = ci.runs("app", "APP-1");
    expect(timed).toMatchObject({
      startedAt: "2026-12-08T09:00:00Z",
      completedAt: "2026-12-08T09:02:30Z",
      durationMs: 150_000,
    });
    expect(untimed).toMatchObject({ startedAt: null, completedAt: null, durationMs: null });
  });

  it("keeps the times a run was recorded with when it is read again without them", () => {
    const ci = record();
    const timed = { startedAt: "2026-12-08T09:00:00Z", completedAt: "2026-12-08T09:01:00Z" };
    ci.record("app", "web", "APP-1", "b", [{ ...run(1, "test", "success"), ...timed }]);
    ci.record("app", "web", "APP-1", "b", [run(1, "test", "success")]);
    expect(ci.runs("app", "APP-1")[0]).toMatchObject({ ...timed, durationMs: 60_000 });
  });

  it("reads the median duration of a job's successful runs", () => {
    const ci = record();
    const at = (seconds: number) => ({
      startedAt: "2026-12-08T09:00:00Z",
      completedAt: new Date(Date.parse("2026-12-08T09:00:00Z") + seconds * 1000).toISOString(),
    });
    ci.record("app", "web", "APP-1", "b", [
      { ...run(1, "test", "success"), ...at(10) },
      { ...run(2, "test", "success"), ...at(300) },
      { ...run(3, "test", "success"), ...at(40) },
      { ...run(4, "test", "failure"), ...at(9000) },
      run(5, "test", "success"),
      { ...run(6, "lint", "success"), ...at(5) },
    ]);
    expect(ci.medianDurationMs("app", "web", "test")).toBe(40_000);
    ci.record("app", "web", "APP-1", "b", [{ ...run(7, "test", "success"), ...at(100) }]);
    expect(ci.medianDurationMs("app", "web", "test")).toBe(70_000);
    expect(ci.medianDurationMs("app", "web", "build")).toBeNull();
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

describe("the quarantine of flaky tests (FIX-139)", () => {
  const T0 = new Date("2026-12-08T10:00:00Z");
  const days = (n: number) => new Date(T0.getTime() + n * 24 * 60 * 60_000);
  const TEST = "src/a.test.ts > adds";

  it("says which tests a run found flaky, and only once for the same evidence", () => {
    const ci = record();
    ci.recordRuns("app", "web", "APP-1", "b", [run(1, "test", "failure", [TEST])]);
    expect(ci.recordRuns("app", "web", "APP-1", "b", [run(2, "test", "success")]).tests).toEqual([
      { test: TEST, job: "test", sha: SHA },
    ]);
    expect(ci.recordRuns("app", "web", "APP-1", "b", [run(2, "test", "success")]).tests).toEqual([]);
  });

  it("keeps a test quarantined until its expiry, then lets it out", () => {
    const ci = record();
    expect(ci.quarantine("app", "web", TEST, "FIX-1", T0, days(14)).entered).toBe(true);
    expect(ci.isQuarantined("app", "web", TEST, days(13))).toBe(true);
    expect(ci.quarantined("app", days(13)).map((q) => [q.test, q.owner])).toEqual([[TEST, "FIX-1"]]);
    expect(ci.isQuarantined("app", "web", TEST, days(14))).toBe(false);
    expect(ci.quarantined("app", days(14))).toEqual([]);
  });

  it("does not quarantine again a test already in quarantine", () => {
    const ci = record();
    ci.quarantine("app", "web", TEST, "FIX-1", T0, days(14));
    const again = ci.quarantine("app", "web", TEST, "FIX-2", days(1), days(15));
    expect(again.entered).toBe(false);
    expect(again.quarantine).toMatchObject({ owner: "FIX-1", entries: 1, expiresAt: days(14).toISOString() });
  });

  it("re-enters an expired test with its owner kept and its counts carried on", () => {
    const ci = record();
    ci.quarantine("app", "web", TEST, "FIX-1", T0, days(14));
    ci.countFailure("app", "web", TEST);
    const again = ci.quarantine("app", "web", TEST, null, days(20), days(34));
    expect(again.entered).toBe(true);
    expect(again.quarantine).toMatchObject({ owner: "FIX-1", entries: 2, failures: 3 });
    expect(ci.isQuarantined("app", "web", TEST, days(21))).toBe(true);
  });

  it("reads the file of a test name, or none when it names no safe path", () => {
    expect(testFile("src/a.test.ts > math > adds")).toBe("src/a.test.ts");
    expect(testFile("tests/test_api.py::test_login")).toBe("tests/test_api.py");
    expect(testFile("Button › renders")).toBeNull();
    expect(testFile("TestParse")).toBeNull();
    expect(testFile("../etc/passwd.ts > x")).toBeNull();
    expect(testFile("/abs/a.test.ts > x")).toBeNull();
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
