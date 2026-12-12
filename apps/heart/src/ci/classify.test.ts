import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CiJob, type CiVerdict, classify, inspectionFrom, onlyKnownFlaky, ranSince } from "./classify";

const fixtures = join(import.meta.dirname, "../../test/fixtures/ci");
/** A recorded GitHub API answer about one commit's CI. */
const recorded = (name: string) =>
  inspectionFrom(JSON.parse(readFileSync(join(fixtures, `${name}.json`), "utf8")));

describe("classifying CI from recorded GitHub payloads", () => {
  it("calls jobs with no steps and a billing annotation infrastructure, with the user's action", () => {
    const v = classify(recorded("billing"));
    expect(v.kind).toBe("infrastructure");
    if (v.kind !== "infrastructure") return;
    expect(v.cause).toBe("billing");
    expect(v.detail).toContain("spending limit");
    expect(v.action).toContain("Billing and plans");
    expect(v.signature).toBe("infra:billing");
    expect(v.startedAt).toBe("2026-12-07T14:02:11Z");
  });

  it("calls a job no runner picked up infrastructure", () => {
    const v = classify(recorded("no-runner"));
    expect(v).toMatchObject({ kind: "infrastructure", cause: "no_runner" });
  });

  it("calls a job with no steps and no annotation infrastructure", () => {
    const i = recorded("billing");
    const v = classify({ ...i, jobs: i.jobs.map((j) => ({ ...j, messages: [] })) });
    expect(v).toMatchObject({ kind: "infrastructure", cause: "not_started" });
  });

  it("calls a failure on a rerun that passed before flaky, and one that then passed flaky and green", () => {
    expect(classify(recorded("flaky"))).toEqual({
      kind: "flaky",
      green: true,
      jobs: ["e2e"],
      signature: "flaky:e2e",
      startedAt: "2026-12-07T17:08:00Z",
    });
    const i = recorded("flaky");
    // The same jobs with the attempts the other way round: it passed, then failed on the rerun.
    const swapped = {
      ...i,
      jobs: i.jobs.map((j) => ({ ...j, attempt: j.attempt === 1 ? 2 : 1 })),
    };
    expect(classify(swapped)).toMatchObject({ kind: "flaky", green: false, jobs: ["e2e"] });
  });

  it("calls a test that fails on every attempt a code failure named after the test", () => {
    const v = classify(recorded("code"));
    expect(v).toEqual({
      kind: "code",
      failing: ["apps/heart/src/scheduler/select.test.ts > select > picks the oldest ready card"],
      signature: "code:apps/heart/src/scheduler/select.test.ts > select > picks the oldest ready card",
      startedAt: "2026-12-07T16:09:00Z",
      named: "tests",
    });
  });

  it("names the failing job and step when no test annotation exists", () => {
    const i = recorded("code");
    const v = classify({ ...i, jobs: i.jobs.map((j) => ({ ...j, failures: [] })) });
    expect(v).toMatchObject({ kind: "code", failing: ["check › Run pnpm test"], named: "jobs" });
  });

  it("waits while a job runs, and says none without runs", () => {
    expect(classify(recorded("pending"))).toEqual({ kind: "pending" });
    expect(classify({ sha: null, startedAt: null, jobs: [] })).toEqual({ kind: "none" });
    expect(classify(null)).toEqual({ kind: "none" });
  });

  it("tells when jobs ran again after a moment", () => {
    expect(ranSince(recorded("code"), "2026-12-07T16:00:00Z")).toBe(true);
    expect(ranSince(recorded("code"), "2026-12-07T16:10:00Z")).toBe(false);
    expect(ranSince(recorded("billing"), "2026-12-07T14:00:00Z")).toBe(false);
  });

  it("rejects a payload of another shape", () => {
    expect(() => inspectionFrom({ runs: {} })).toThrow();
  });
});

const job = (over: Partial<CiJob>): CiJob => ({
  name: "unit",
  run: 1,
  attempt: 1,
  status: "completed",
  conclusion: "failure",
  steps: 6,
  failedSteps: [],
  messages: [],
  failures: [],
  ...over,
});
const at = (jobs: CiJob[]) => ({ sha: "a".repeat(40), startedAt: "2026-12-11T10:00:00Z", jobs });
const TEST = "src/api.test.ts > api > logs in";

describe("telling a code failure from flaky and cancelled CI (FIX-250)", () => {
  it("calls a named failing test that failed again on the re-run a code failure, though a job of that name passed in another run", () => {
    const v = classify(
      at([
        job({ run: 1, attempt: 1, failures: [TEST] }),
        job({ run: 1, attempt: 2, failures: [TEST] }),
        job({ run: 2, attempt: 1, conclusion: "success" }),
      ]),
    );
    expect(v).toMatchObject({ kind: "code", failing: [TEST] });
  });

  it("neither calls flaky nor code an aggregate job that is red only because two jobs were cancelled", () => {
    const v = classify(
      at([
        job({ name: "unit (1/2)", conclusion: "cancelled", steps: 0 }),
        job({ name: "unit (2/2)", conclusion: "cancelled", steps: 3 }),
        job({ name: "ci", failedSteps: ["Check results"] }),
        job({ name: "lint", conclusion: "success" }),
      ]),
    );
    expect(v).toMatchObject({ kind: "infrastructure", cancelled: true });
  });

  it("still calls a failing test code when another job of the run was cancelled", () => {
    const v = classify(
      at([
        job({ name: "unit", failures: [TEST] }),
        job({ name: "e2e", conclusion: "cancelled", steps: 0 }),
        job({ name: "ci", failedSteps: ["Check results"] }),
      ]),
    );
    expect(v).toMatchObject({ kind: "code", failing: [TEST] });
  });

  it("keeps a runner outage (cancelled jobs with no steps and GitHub's message) an incident, not a re-run", () => {
    const v = classify(recorded("no-runner"));
    expect(v).toMatchObject({ kind: "infrastructure", cause: "no_runner" });
    expect(v).not.toHaveProperty("cancelled");
  });
});

describe("known-flaky code failures (FIX-248)", () => {
  const code = (failing: string[], named?: "tests" | "jobs"): Extract<CiVerdict, { kind: "code" }> => ({
    kind: "code",
    failing,
    signature: `code:${failing.join("|")}`,
    startedAt: null,
    ...(named ? { named } : {}),
  });
  const known = (t: string) => t.startsWith("flaky");

  it("calls a code failure of only known-flaky tests known flaky", () => {
    expect(onlyKnownFlaky(code(["flaky > a", "flaky > b"], "tests"), known)).toBe(true);
  });

  it("never calls a failure with one test outside the known-flaky ones known flaky", () => {
    expect(onlyKnownFlaky(code(["flaky > a", "real > b"], "tests"), known)).toBe(false);
  });

  it("never calls a failure that names only jobs and steps known flaky", () => {
    expect(onlyKnownFlaky(code(["flaky › Run pnpm test"], "jobs"), () => true)).toBe(false);
  });
});
