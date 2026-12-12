import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { CiVerdict } from "../ci/classify";
import { CiHealth } from "../ci/health";
import { Db } from "../db/database";
import { ciFixMessage } from "../pipeline/ci-fix";
import { RunnerCi, timeoutNote } from "../pipeline/ci-heal";
import { RunnerCiGate } from "../pipeline/runner/ci-gate";

const project = { slug: "app", repos: [{ name: "app", path: "/x", github: "a/app" }] } as unknown as Project;
const card = { id: "SWEEP-1", repo: "app" } as unknown as Card;
const SHA = "a".repeat(40);

const timedOut: CiVerdict = {
  kind: "code",
  failing: ["unit (heart) › Run pnpm test:heart-unit"],
  signature: "code:x",
  startedAt: null,
  named: "jobs",
  timeouts: [{ job: "unit (heart)", minutes: 15, step: "Run pnpm test:heart-unit" }],
};
const cancelled = (sha: string): CiVerdict => ({
  kind: "infrastructure",
  cause: "no_runner",
  detail: "cancelled",
  action: "",
  signature: "infra:no_runner",
  startedAt: null,
  cancelled: true,
  sha,
});

/** The CI gate with a scripted check state and verdicts, counting the re-runs it asks for. */
function gate(verdicts: CiVerdict[], states: string[] = Array(10).fill("cancelled")) {
  const db = new Db(`${tempDir("ci-timeout")}/state.db`);
  const health = new CiHealth({
    db,
    now: () => new Date("2026-12-12T10:00:00Z"),
    notify: () => {},
    inspect: async () => null,
    rerun: async () => {},
    defaultBranch: async () => "main",
    resumeBlocked: () => {},
  });
  const reruns: string[] = [];
  const queue = [...verdicts];
  const states_ = [...states];
  const self = {
    active: new Map(),
    ciWaits: new Set<string>(),
    d: {
      checksPollMs: 1,
      ciHealth: health,
      backend: {
        checks: async () => states_.shift() ?? "cancelled",
        rerunChecks: async (_p: Project, _c: Card, branch: string) => void reruns.push(branch),
      },
    },
    ciVerdict: async () => queue.shift() ?? null,
  };
  const watch = (c: Card = card) => RunnerCiGate.prototype.watchCi.call(self as never, project, c, "feat/x");
  return { watch, reruns, health };
}

describe("a CI job that hits its timeout (FIX-254)", () => {
  it("ends the CI wait as a failure at once, with no re-run, so the fang's turn gets it", async () => {
    const t = gate([timedOut]);
    expect(await t.watch()).toBe("failure");
    expect(t.reruns).toEqual([]);
  });

  it("names the job, the limit and the end of its log in the fang's CI-fix turn", async () => {
    const log = "ok 1\nok 2\nstuck in api.test.ts > logs in";
    const self = {
      d: { backend: { checkLog: async () => log, checkRuns: async () => [] } },
      ci: { recordRuns: () => ({ jobs: [], tests: [] }) },
      fangOf: () => undefined,
      clock: () => new Date(),
    };
    const runs = [{ id: 7, name: "unit (heart)", sha: SHA, conclusion: "cancelled" as string | null }];
    const run = Object.assign(self, {
      waitForChecks: async () => "failure",
      ciVerdict: async () => timedOut,
      recordCi: RunnerCi.prototype.recordCi,
    });
    run.d.backend.checkRuns = async () => runs as never;
    const { ci, state } = await RunnerCi.prototype.finishedCi.call(
      run as never,
      project,
      card,
      "feat/x",
      new Set(),
    );
    expect(state).toBe("failure");
    expect(ci?.runs.map((r) => r.conclusion)).toEqual(["timed_out"]);
    const message = ciFixMessage({
      sha: SHA,
      attempt: 1,
      jobs: ci?.runs ?? [],
      protocol: timeoutNote(ci?.timeouts ?? []),
    });
    expect(message).toContain("`unit (heart)` ran until its limit of 15 minutes stopped it");
    expect(message).toContain("stuck in api.test.ts > logs in");
  });

  it("re-runs a job cancelled before it ran once for the commit, and gives its second cancellation to the fang", async () => {
    const t = gate([cancelled(SHA), cancelled(SHA)]);
    expect(await t.watch()).toBe("failure");
    expect(t.reruns).toEqual(["feat/x"]);
  });

  it("does not re-run a new commit's cancellation of a card that already used its re-runs", async () => {
    const t = gate([cancelled("b"), cancelled("b"), cancelled("c"), cancelled("c"), cancelled("d")]);
    expect(await t.watch()).toBe("failure");
    expect(await t.watch()).toBe("failure");
    expect(await t.watch()).toBe("failure");
    expect(t.reruns).toEqual(["feat/x", "feat/x"]);
  });
});
