import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { GitHub } from "../github/github";
import { CiRecord } from "../pipeline/ci-record";
import { type CiInspection, type CiVerdict, classify, inspectionFrom } from "./classify";
import { CiHealth, PROBE_EVERY_MS, SYSTEMIC_WINDOW_MS } from "./health";

const fixtures = join(import.meta.dirname, "../../test/fixtures/ci");
const recorded = (name: string): CiInspection =>
  inspectionFrom(JSON.parse(readFileSync(join(fixtures, `${name}.json`), "utf8")));
/** A recorded inspection moved to another start time (a later run of the same kind). */
const at = (name: string, startedAt: string): CiInspection => ({ ...recorded(name), startedAt });
const green: CiInspection = {
  sha: "g",
  startedAt: "2026-12-08T09:00:00Z",
  jobs: [
    {
      name: "check",
      run: 1,
      attempt: 1,
      status: "completed",
      conclusion: "success",
      steps: 9,
      failedSteps: [],
      messages: [],
      failures: [],
    },
  ],
};

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "app", path: "/nowhere", github: "acme/app" }],
};
const card = (id: string): Card => ({
  id,
  title: id,
  project: "app",
  repo: "app",
  type: "feat",
  risk: "low",
  status: "in_progress",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 100_000,
  acceptance: ["works"],
  references: [],
  createdAt: "2026-12-08T09:00:00Z",
});

function setup() {
  let now = new Date("2026-12-08T10:00:00.000Z");
  const refs = new Map<string, CiInspection | null>();
  const notes: Array<{ event: string; title: string; body: string }> = [];
  const reruns: string[] = [];
  const refReruns: string[] = [];
  const resumed: string[] = [];
  const logs: string[] = [];
  /** Errors the fake GitHub throws, until cleared. */
  const fail = { rerun: null as string | null };
  /** When set, pull request reruns go to this GitHub client instead of the fake list. */
  const via = { github: null as GitHub | null };
  const db = new Db(join(tempDir("ci-health"), "state.db"));
  const health = new CiHealth({
    db,
    now: () => now,
    notify: (event, title, body) => notes.push({ event, title, body }),
    inspect: async (_repo, ref) => refs.get(ref) ?? null,
    rerun: async (_p, _c, branch) => {
      if (via.github) return await via.github.rerunUnsuccessful("acme/app", branch);
      if (fail.rerun) throw new Error(fail.rerun);
      reruns.push(branch);
    },
    rerunRef: async (_p, repo, ref) => {
      refReruns.push(`${repo.name}@${ref}`);
    },
    defaultBranch: async () => "main",
    exempt: (_p, id) => id === "FIX-9",
    resumeBlocked: (p) => resumed.push(p),
    log: (m) => logs.push(m),
  });
  return {
    db,
    health,
    refs,
    notes,
    reruns,
    refReruns,
    resumed,
    logs,
    fail,
    via,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe("CI health", () => {
  it("records a failed pull request CI run with its failed tests when it reads a card's checks", async () => {
    const t = setup();
    t.refs.set("feat/APP-4-thing", recorded("code"));
    await t.health.inspectCard(project, card("APP-4"), "feat/APP-4-thing");
    const runs = new CiRecord(t.db, () => new Date()).runs("app", "APP-4");
    expect(runs.map((r) => [r.runId, r.conclusion])).toEqual([
      [35718300001, "failure"],
      [35718300002, "failure"],
    ]);
    expect(runs[1]?.failedTests.length).toBeGreaterThan(0);
    expect(runs[1]?.failedTests[0]).toContain("apps/heart/src/scheduler/select.test.ts");
  });

  it("opens one incident with one notification for an infrastructure failure, and the card waits", () => {
    const t = setup();
    const billing = classify(recorded("billing"));
    expect(t.health.report(project, card("APP-1"), billing)).toBe("wait");
    expect(t.health.report(project, card("APP-1"), billing)).toBe("wait");
    expect(t.notes).toHaveLength(1);
    expect(t.notes[0]?.event).toBe("machine.problem");
    expect(t.notes[0]?.title).toContain("billing");
    expect(t.notes[0]?.body).toContain("Billing and plans");
    expect(t.health.incident("app")?.kind).toBe("infrastructure");
    // One card's CI not running pauses nothing else yet.
    expect(t.health.paused("app")).toBe(false);
    expect(t.health.blocking("app", "APP-1")).toBe(true);
  });

  it("pauses merges when the same infrastructure failure hits a second card within 30 minutes", () => {
    const t = setup();
    const billing = classify(recorded("billing"));
    t.health.report(project, card("APP-1"), billing);
    t.advance(10 * 60_000);
    expect(t.health.report(project, card("APP-2"), billing)).toBe("wait");
    expect(t.health.paused("app")).toBe(true);
    expect(t.health.incident("app")?.cards).toEqual(["APP-1", "APP-2"]);
    expect(t.notes).toHaveLength(1);
  });

  it("fails a card whose test fails alone, and pauses when the same test fails on a second card", () => {
    const t = setup();
    const code = classify(recorded("code"));
    expect(t.health.report(project, card("APP-1"), code)).toBe("fail");
    expect(t.health.paused("app")).toBe(false);
    t.advance(5 * 60_000);
    expect(t.health.report(project, card("APP-2"), code)).toBe("wait");
    expect(t.health.paused("app")).toBe(true);
    expect(t.health.incident("app")?.kind).toBe("failing_test");
    expect(t.notes).toHaveLength(1);
  });

  it("does not pause for the same test failing on two cards more than 30 minutes apart", () => {
    const t = setup();
    const code = classify(recorded("code"));
    t.health.report(project, card("APP-1"), code);
    t.advance(SYSTEMIC_WINDOW_MS + 60_000);
    expect(t.health.report(project, card("APP-2"), code)).toBe("fail");
    expect(t.health.paused("app")).toBe(false);
  });

  it("closes the incident when jobs start again, re-runs waiting pull requests and resumes blocked cards", async () => {
    const t = setup();
    t.health.report(project, card("APP-1"), classify(recorded("billing")));
    const leave = t.health.wait(project, card("APP-1"), "feat/APP-1-x");
    expect(t.health.waiting("app/APP-1")).toBe(true);
    // Still billing: the probe asks the canary's CI to run again, and the incident stays.
    t.refs.set("feat/APP-1-x", at("billing", "2026-12-08T10:01:00Z"));
    await t.health.probe([project]);
    expect(t.health.incident("app")).not.toBeNull();
    expect(t.reruns).toEqual(["feat/APP-1-x"]);
    // Billing fixed: the next run starts its jobs.
    t.advance(PROBE_EVERY_MS);
    t.refs.set("feat/APP-1-x", at("pending", "2026-12-08T10:04:00Z"));
    await t.health.probe([project]);
    expect(t.health.incident("app")).toBeNull();
    expect(t.reruns).toEqual(["feat/APP-1-x", "feat/APP-1-x"]);
    expect(t.resumed).toEqual(["app"]);
    expect(t.health.recoveredAt("app")).toBe(Date.parse("2026-12-08T10:05:00.000Z"));
    leave();
    expect(t.health.waiting("app/APP-1")).toBe(false);
  });

  it("closes an infrastructure incident when jobs run on the default branch", async () => {
    const t = setup();
    t.health.report(project, card("APP-1"), classify(recorded("billing")));
    t.refs.set("main", { ...green, startedAt: "2026-12-08T10:02:00Z" });
    await t.health.probe([project]);
    expect(t.health.incident("app")).toBeNull();
    expect(t.resumed).toEqual(["app"]);
  });

  it("opens an infrastructure incident when jobs did not run on the default branch, and asks it to run again", async () => {
    const t = setup();
    t.refs.set("main", recorded("billing"));
    await t.health.probe([project]);
    expect(t.health.incident("app")?.kind).toBe("infrastructure");
    expect(t.notes).toEqual([expect.objectContaining({ event: "machine.problem" })]);
    // No pull request waits: the default branch is the one asked to run again, at each probe.
    expect(t.refReruns).toEqual(["app@main"]);
    t.advance(PROBE_EVERY_MS);
    await t.health.probe([project]);
    expect(t.refReruns).toEqual(["app@main", "app@main"]);
    expect(t.notes).toHaveLength(1);
    // Jobs run again: the incident closes.
    t.advance(PROBE_EVERY_MS);
    t.refs.set("main", { ...green, startedAt: "2026-12-08T10:09:00Z" });
    await t.health.probe([project]);
    expect(t.health.incident("app")).toBeNull();
  });

  it("leaves a code failure on the default branch to main's health (FIX-110)", async () => {
    const t = setup();
    t.refs.set("main", recorded("code"));
    await t.health.probe([project]);
    expect(t.health.incident("app")).toBeNull();
    expect(t.notes).toEqual([]);
  });

  it("never makes an exempt card (a red main's critical fix) wait for an incident", () => {
    const t = setup();
    t.health.report(project, card("APP-1"), classify(recorded("billing")));
    t.health.report(project, card("APP-2"), classify(recorded("billing")));
    expect(t.health.paused("app")).toBe(true);
    // Nothing would hold the exempt card while it waited: a "wait" would retry its merge at once, forever.
    expect(t.health.paused("app", "FIX-9")).toBe(false);
    expect(t.health.blocking("app", "FIX-9")).toBe(false);
    expect(t.health.report(project, card("FIX-9"), classify(recorded("code")))).toBe("fail");
    expect(t.health.report(project, card("FIX-9"), classify(recorded("billing")))).toBe("fail");
    expect(t.health.incident("app")?.cards).not.toContain("FIX-9");
    // Any other card still waits, and is held while it does.
    expect(t.health.report(project, card("APP-8"), classify(recorded("billing")))).toBe("wait");
    expect(t.health.blocking("app", "APP-8")).toBe(true);
  });

  it("logs a canary rerun that fails, and keeps the incident open", async () => {
    const t = setup();
    t.health.report(project, card("APP-1"), classify(recorded("billing")));
    t.health.wait(project, card("APP-1"), "feat/APP-1-x");
    t.refs.set("feat/APP-1-x", at("billing", "2026-12-08T10:01:00Z"));
    t.fail.rerun = "Resource not accessible by integration";
    await t.health.probe([project]);
    expect(t.logs.some((l) => l.includes("APP-1") && l.includes("Resource not accessible"))).toBe(true);
    expect(t.health.incident("app")).not.toBeNull();
  });

  it("logs no failure when the CI it asks to run again is already running", async () => {
    const t = setup();
    let posts = 0;
    t.via.github = GitHub.withToken("test", async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (url.includes("/check-runs"))
        return json({ total_count: 1, check_runs: [{ conclusion: "failure", check_suite: { id: 11 } }] });
      if (init?.method !== "POST")
        return json({ total_count: 1, workflow_runs: [{ id: 99, conclusion: "failure" }] });
      posts++;
      return json({ message: "This workflow is already running" }, 403);
    });
    t.health.report(project, card("APP-1"), classify(recorded("billing")));
    t.health.wait(project, card("APP-1"), "feat/APP-1-x");
    t.refs.set("feat/APP-1-x", at("billing", "2026-12-08T10:01:00Z"));
    await t.health.probe([project]);
    // Jobs run again: closing the incident asks the waiting pull request to run once more.
    t.advance(PROBE_EVERY_MS);
    t.refs.set("feat/APP-1-x", at("pending", "2026-12-08T10:04:00Z"));
    await t.health.probe([project]);
    expect(posts).toBe(2);
    expect(t.health.incident("app")).toBeNull();
    expect(t.logs.filter((l) => l.includes("failed"))).toEqual([]);
  });

  it("ends a failing-test incident when the failure does not come back, without counting the same runs again", async () => {
    const t = setup();
    const code = classify(recorded("code"));
    t.health.report(project, card("APP-1"), code);
    t.health.report(project, card("APP-2"), code);
    t.refs.set("main", green);
    t.advance(SYSTEMIC_WINDOW_MS + 60_000);
    await t.health.probe([project]);
    expect(t.health.incident("app")).toBeNull();
    expect(t.reruns).toEqual([]);
    // The cards that waited report the same runs again: they fail now, and nothing pauses.
    expect(t.health.report(project, card("APP-1"), code)).toBe("fail");
    expect(t.health.report(project, card("APP-2"), code)).toBe("fail");
    expect(t.health.paused("app")).toBe(false);
  });

  it("probes a project at most once per interval", async () => {
    const t = setup();
    let calls = 0;
    t.refs.set("main", green);
    const inspect = t.refs.get.bind(t.refs);
    t.refs.get = (k: string) => {
      calls++;
      return inspect(k);
    };
    await t.health.probe([project]);
    await t.health.probe([project]);
    expect(calls).toBe(1);
  });
});

describe("re-running cancelled CI (FIX-254)", () => {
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

  it("re-runs the first cancellation of a commit and sends the second one of the same commit to the fang", () => {
    const t = setup();
    expect(t.health.report(project, card("APP-1"), cancelled("a"))).toBe("rerun");
    expect(t.health.report(project, card("APP-1"), cancelled("a"))).toBe("fail");
  });

  it("does not repeat a re-run on each new commit of the same card", () => {
    const t = setup();
    const reactions = ["a", "b", "c", "d"].map((sha) =>
      t.health.report(project, card("APP-1"), cancelled(sha)),
    );
    expect(reactions).toEqual(["rerun", "rerun", "fail", "fail"]);
  });

  it("gives another card its own re-run of the same commit", () => {
    const t = setup();
    t.health.report(project, card("APP-1"), cancelled("a"));
    expect(t.health.report(project, card("APP-2"), cancelled("a"))).toBe("rerun");
  });
});
