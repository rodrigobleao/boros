import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { CiInspection } from "../ci/classify";
import { INFRA_RERUN_WAIT_MS, MAIN_INFRA_HOLD } from "../ci/main-health";
import type { CheckState } from "../core/backend";
import { MAIN_CHECK_MS } from "./main-health";

afterEach(stopHeart);

/**
 * A CI run whose only job failed in its checkout on a GitHub 503: GitHub's infrastructure, never the project's code
 * (boros#1421).
 */
const checkout503 = (sha: string): CiInspection => ({
  sha,
  startedAt: "2026-12-09T10:00:00Z",
  jobs: [
    {
      name: "check",
      run: 1,
      attempt: 1,
      status: "completed",
      conclusion: "failure",
      steps: 3,
      failedSteps: ["Run actions/checkout@v4"],
      messages: ["fatal: unable to access 'https://github.com/o/r/': The requested URL returned error: 503"],
      failures: [],
    },
  ],
});

const failedJob = {
  job: "check",
  steps: [{ name: "Run pnpm check", startedAt: null, completedAt: null }],
  log: "2026-12-09T10:00:00.0000000Z FAIL src/broken.test.ts > adds\n2026-12-09T10:00:01.0000000Z ##[error]Process completed with exit code 1.",
};

/**
 * A project whose main is green and pushed to a remote; `breakMain` pushes a commit whose CI fails. Each re-run of
 * main's failed jobs is recorded with the fake clock's time.
 */
function board(opts: { fixHangs?: boolean } = {}) {
  let clock = new Date("2026-12-09T10:00:00.000Z");
  const env = setup(
    {
      respond: (o) => (o.level === "investigator" ? approve : o.level === "executor" ? report("done") : "ok"),
      hang: (o) => opts.fixHangs === true && o.level === "executor" && o.cwd.endsWith("FIX-1"),
      writes: { "src/a.ts": "a\n" },
    },
    undefined,
    { now: () => clock },
  );
  const remote = join(env.root, "origin.git");
  git(env.root, "init", "-q", "--bare", "-b", "main", remote);
  git(env.code, "remote", "add", "origin", remote);
  git(env.code, "push", "-q", "origin", "main");
  const ci = new Map<string, CheckState>();
  env.backend.refCheck = (_repo, ref) => ci.get(ref) ?? "success";
  env.backend.refFailedJobLogs = [failedJob];
  const reruns: number[] = [];
  const rerun = env.backend.rerunFailedJobs.bind(env.backend);
  env.backend.rerunFailedJobs = async (...args: Parameters<typeof rerun>) => {
    reruns.push(clock.getTime());
    return rerun(...args);
  };
  const project = env.heart.projects.get("app");
  const create = async (id: string, extra: Partial<Card> = {}) =>
    env.backend.createCard(
      project,
      Card.parse({
        ...newCard(id, extra),
        project: "app",
        createdAt: "2026-12-09T00:00:00Z",
        status: "ready",
      }),
    );
  const breakMain = () => {
    writeFileSync(join(env.code, "src/broken.ts"), "broken\n");
    git(env.code, "add", "-A");
    git(env.code, "commit", "-qm", "feat(APP-0): break main");
    git(env.code, "push", "-q", "origin", "main");
    const sha = git(env.code, "rev-parse", "HEAD").trim();
    ci.set(sha, "failure");
    return sha;
  };
  const later = async (ms = MAIN_CHECK_MS) => {
    clock = new Date(clock.getTime() + ms);
    await env.heart.tick();
  };
  const start = clock.getTime();
  const fixCards = () => [...env.backend.cards.values()].filter((c) => c.priorityCritical);
  const status = (id: string) => env.backend.cards.get(`app/${id}`)?.status;
  return { ...env, project, ci, reruns, create, breakMain, later, start, fixCards, status };
}

describe("an infrastructure failure on main (boros#1449)", () => {
  it("reruns the failed jobs at most ci.infraReruns times with a growing wait, filing no fix card and holding nothing", async () => {
    const t = board();
    t.settings.update({ ci: { infraReruns: 3 } });
    await t.heart.tick();
    await t.create("APP-2", { writeScope: ["docs/**"] });
    const broken = t.breakMain();
    t.backend.ciRecords.set(broken, checkout503(broken));

    // An hour of readings, one every MAIN_CHECK_MS.
    for (let i = 0; i < 30; i++) {
      await t.later();
      if (t.reruns.length === 1) {
        // While it re-runs, no card is held and no incident opens.
        const card = t.backend.cards.get("app/APP-2") as Card;
        expect(t.heart.mainHold("app", card)).toBeNull();
        expect(t.heart.mainHealth.incident("app", "web")).toBeNull();
      }
    }

    expect(t.backend.refReruns).toEqual([`web@${broken}`, `web@${broken}`, `web@${broken}`]);
    const minutes = t.reruns.map((at) => (at - t.start) / 60_000);
    const gaps = minutes.slice(1).map((m, i) => m - (minutes[i] ?? 0));
    // The first re-run at once, then a wait of at least 5 minutes, then at least 10: each wait grows.
    expect(minutes[0]).toBe(MAIN_CHECK_MS / 60_000);
    expect(gaps[0]).toBeGreaterThanOrEqual(INFRA_RERUN_WAIT_MS / 60_000);
    expect(gaps[1]).toBeGreaterThanOrEqual((2 * INFRA_RERUN_WAIT_MS) / 60_000);
    expect(gaps[1]).toBeGreaterThan(gaps[0] ?? 0);
    expect(t.fixCards()).toEqual([]);
    expect(t.heart.mainHealth.incident("app", "web")).toBeNull();
  });

  it("holds new cards with a digest note once the reruns are spent, files no fix card and starts no fang", async () => {
    const t = board();
    t.settings.update({ ci: { infraReruns: 1 } });
    await t.heart.tick();
    await t.create("APP-2", { writeScope: ["docs/**"] });
    const broken = t.breakMain();
    t.backend.ciRecords.set(broken, checkout503(broken));
    for (let i = 0; i < 10; i++) await t.later();

    expect(t.backend.refReruns).toEqual([`web@${broken}`]);
    const card = t.backend.cards.get("app/APP-2") as Card;
    expect(t.heart.mainHold("app", card)).toContain(MAIN_INFRA_HOLD);
    const note = t.db.get<{ title: string; detail: string }>(
      "SELECT title, detail FROM digest_items WHERE project = 'app' AND kind = 'note' AND ref LIKE 'main-infra:%'",
    );
    expect(note?.title).toContain(MAIN_INFRA_HOLD);
    expect(note?.detail).toContain("No fix card is filed");

    const refused = await t.heart.command("app", "bite", "APP-2");
    expect(refused).toContain(MAIN_INFRA_HOLD);
    expect(refused).toContain("once main's CI passes");
    expect(refused).not.toContain("Follow the fix on the board");
    await t.heart.command("app", "eat");
    await t.later(5_000);
    expect(t.heart.runningCards()).toEqual([]);
    expect(t.status("APP-2")).toBe("ready");
    expect(t.fixCards()).toEqual([]);
    expect(t.heart.mainHealth.incident("app", "web")).toBeNull();

    // Main's CI passes again: the hold lifts.
    t.ci.set(broken, "success");
    await t.later();
    expect(t.heart.mainHold("app", card)).toBeNull();
  });

  it("closes a red main's fix card and stops its fang when main turns green at the same commit", async () => {
    const t = board({ fixHangs: true });
    await t.heart.tick();
    // A project failure: re-run once, then the incident and its fix card, as before.
    const broken = t.breakMain();
    await t.later();
    await t.later(16 * 60_000);
    expect(t.heart.mainHealth.incident("app", "web")?.fixCard).toBe("FIX-1");
    await t.heart.command("app", "bite", "FIX-1");
    await until(() => t.heart.runner.turnsRunning().includes("app/FIX-1"));

    // CI passes when it runs again, with no new commit on main: the failure was never the code's.
    t.ci.set(broken, "success");
    for (let i = 0; i < 3 && t.heart.mainHealth.incident("app", "web"); i++) await t.later();
    expect(t.heart.mainHealth.incident("app", "web")).toBeNull();
    await until(() => t.status("FIX-1") === "cancelled");
    await until(() => !t.heart.runningCards().includes("app/FIX-1"));
    const said = t.backend.comments.filter((c) => c.card === "FIX-1").map((c) => c.body);
    expect(said.some((b) => b.includes("no new code commit") && b.includes("not the code's"))).toBe(true);
    await t.heart.idle();
  });
});
