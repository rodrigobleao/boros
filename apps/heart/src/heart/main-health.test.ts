import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type EventName } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { CardsBackend, CheckState } from "../core/backend";
import { FREE_RETRY } from "../pipeline/recovery";
import { MAIN_CHECK_MS, mainRemote } from "./main-health";

afterEach(stopHeart);

const failedJob = {
  job: "check",
  steps: [{ name: "Run pnpm check", startedAt: null, completedAt: null }],
  log: "2026-12-09T10:00:00.0000000Z FAIL src/broken.test.ts > adds\n2026-12-09T10:00:01.0000000Z ##[error]Process completed with exit code 1.",
};

/**
 * A project whose repository has a remote, main green at `green`; `breakMain` pushes a commit whose CI fails. Main's
 * CI reads `ci` by commit; card branches read `cardCi`, by card.
 */
async function redMainBoard() {
  let clock = new Date("2026-12-09T10:00:00.000Z");
  const env = setup(
    {
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        if (opts.level !== "executor") return "ok";
        // The incident's fix fails once: its fang cannot find the cause.
        return opts.cwd.endsWith("FIX-1")
          ? report("blocked", { summary: "cannot find the cause" })
          : report("done");
      },
      writes: { "src/a.ts": "a\n" },
    },
    undefined,
    { now: () => clock },
  );
  const notified: EventName[] = [];
  const notify = env.heart.notify.bind(env.heart);
  env.heart.notify = (event, title, body, url) => {
    notified.push(event);
    notify(event, title, body, url);
  };
  // Any overlap waits: the fix's files are at the shared-file limit while APP-1 runs.
  env.settings.update({ scheduler: { sharedFileConcurrency: 1 } });
  const remote = join(env.root, "origin.git");
  git(env.root, "init", "-q", "--bare", "-b", "main", remote);
  git(env.code, "remote", "add", "origin", remote);
  git(env.code, "push", "-q", "origin", "main");
  const green = git(env.code, "rev-parse", "HEAD").trim();
  const ci = new Map<string, CheckState>([[green, "success"]]);
  env.backend.refCheck = (_repo, ref) => ci.get(ref) ?? "success";
  env.backend.refFailedJobLogs = [failedJob];
  const cardCi = new Map<string, CheckState[]>();
  Object.assign(env.backend, {
    checks: async (...[, card]: Parameters<CardsBackend["checks"]>): Promise<CheckState> =>
      cardCi.get(card.id)?.shift() ?? "none",
  });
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
    writeFileSync(join(env.code, "src/broken.test.ts"), "test\n");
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
  const status = (id: string) => env.backend.cards.get(`app/${id}`)?.status;
  const comments = (id: string) => env.backend.comments.filter((c) => c.card === id).map((c) => c.body);
  /**
   * Waits for the incident's fix to fail, then drops its automatic retry (ADR 0040). The retry comes due on the clock
   * a test advances to read main again, and whether it runs before or after the incident closes depends on how the
   * ticks interleave. Dropped before the clock moves, it never races the closing.
   */
  const fixFailed = async () => {
    await until(() => status("FIX-1") === "blocked");
    env.heart.recovery.clearPending("app", "FIX-1");
  };
  return {
    ...env,
    project,
    notified,
    ci,
    cardCi,
    create,
    breakMain,
    later,
    status,
    comments,
    green,
    fixFailed,
  };
}

describe("a red main stops the line (FIX-110)", () => {
  it("holds new cards, fixes main first, reverts the culprit, and retries what it blocked for free", async () => {
    const t = await redMainBoard();
    await t.heart.tick();
    await t.create("APP-1");
    await t.create("APP-2", { writeScope: ["docs/**"] });
    await t.create("APP-3", { writeScope: ["lib/**"] });

    // APP-1 runs on the green main; main breaks under it, and its own CI fails.
    const broken = t.breakMain();
    t.cardCi.set("APP-1", ["failure", "success"]);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.comments("APP-1").some((b) => b.startsWith("### Waiting for main")));
    expect(t.backend.refReruns).toEqual([`web@${broken}`]);
    expect(t.heart.mainHealth.incident("app", "web")).toBeNull();

    // The re-run fails too: the incident opens, with one notification and a critical fix.
    await t.later(16 * 60_000);
    const incident = t.heart.mainHealth.incident("app", "web");
    expect(incident).toMatchObject({ sha: broken, lastGreen: t.green, fixCard: "FIX-1" });
    expect(t.notified.filter((e) => e === "main.red")).toHaveLength(1);
    const fix = t.backend.cards.get("app/FIX-1");
    expect(fix).toMatchObject({ type: "fix", priorityCritical: true, status: "ready" });
    expect(fix?.writeScope).toEqual(["src/broken.test.ts", "src/broken.ts"]);
    expect(fix?.description).toContain("feat(APP-0): break main");
    expect(t.comments("FIX-1")[0]).toContain("Process completed with exit code 1");
    expect(t.db.kvGet("ci-log:app/FIX-1")).toContain("FAIL src/broken.test.ts");
    expect(t.status("APP-1")).not.toBe("blocked");

    // A card stopped for CI during the incident is retried for free once main is green.
    t.backend.cards.set("app/APP-3", { ...(t.backend.cards.get("app/APP-3") as Card), status: "blocked" });
    const plan = t.heart.recovery.plan("app", "APP-3", "ci_failed");
    t.heart.recovery.record("app", "APP-3", "ci_failed", "CI failed on the pull request.", plan);

    // Nothing new starts: a bite says why and what to do; the eat starts only the fix, past the shared-file limit.
    const refused = await t.heart.command("app", "bite", "APP-2");
    expect(refused).toContain("main of web is red");
    expect(refused).toContain("Bite FIX-1 to fix main now");
    await t.later(5_000);
    expect(t.notified.filter((e) => e === "main.red")).toHaveLength(1);
    await t.heart.command("app", "eat");
    expect(t.heart.runningCards()).toContain("app/FIX-1");
    expect(t.heart.runningCards()).not.toContain("app/APP-2");
    await t.heart.command("app", "bask");
    await t.fixFailed();

    // The fix failed once: a revert of the culprit merge opens and goes through CI, then waits for the user's approval.
    await t.later(5_000);
    await until(() => t.heart.mainHealth.incident("app", "web")?.revert?.state === "approving");
    const pending = t.backend.prs.find((p) => p.branch.startsWith("fix/FIX-1-revert-"));
    expect(pending?.branch).toBe(`fix/FIX-1-revert-${broken.slice(0, 7)}`);
    expect(pending?.merged).toBeFalsy();
    expect(t.status("FIX-1")).toBe("awaiting_approval");
    expect(t.notified).toContain("card.high_risk_approval");
    expect(t.heart.runner.pendingApprovals()).toContain("app/FIX-1");

    // Approved, it merges.
    expect(t.heart.runner.approve("app", "FIX-1")).toBe(true);
    await Promise.all(t.heart.reverting.values());
    const revert = t.backend.prs.find((p) => p.branch.startsWith("fix/FIX-1-revert-"));
    expect(revert?.merged).toBe(true);
    expect(t.status("FIX-1")).toBe("blocked");
    expect(t.heart.mainHealth.incident("app", "web")?.revert?.state).toBe("merged");

    // GitHub lands the revert on main, whose CI passes: the incident closes.
    git(t.code, "push", "-q", "origin", `${revert?.branch}:main`);
    // A read of main started before the revert landed may still be under way: the next reading sees it.
    for (let i = 0; i < 3 && t.heart.mainHealth.incident("app", "web"); i++) await t.later();
    expect(t.heart.mainHealth.incident("app", "web")).toBeNull();
    // The incident reads as closed before the closing ends, when another tick's reading closes it.
    await until(() => t.status("FIX-1") === "cancelled");
    await until(() => t.status("APP-1") === "done");
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();
    const freed = t.heart.recovery.get("app", "APP-3");
    expect(freed).toMatchObject({ note: FREE_RETRY, attempts: { ci_failed: 0 } });
    expect(t.status("FIX-1")).toBe("cancelled");
    expect(t.notified.filter((e) => e === "main.red")).toHaveLength(1);
    await t.heart.idle();
  });

  it("files a flaky-test card and opens no incident when the failure passes on a re-run", async () => {
    const t = await redMainBoard();
    await t.heart.tick();
    const broken = t.breakMain();
    await t.later();
    expect(t.backend.refReruns).toEqual([`web@${broken}`]);
    t.ci.set(broken, "success");
    const flakyCard = () => [...t.backend.cards.values()].find((c) => c.title.startsWith("Flaky CI"));
    // A read of main started before the re-run passed may still be under way: the next reading sees it.
    for (let i = 0; i < 3 && !flakyCard(); i++) await t.later();
    expect(t.heart.mainHealth.incident("app", "web")).toBeNull();
    expect(t.notified).not.toContain("main.red");
    const flaky = flakyCard();
    expect(flaky).toMatchObject({
      status: "ready",
      priorityCritical: false,
      writeScope: ["src/broken.test.ts"],
    });
  });

  it("files one critical fix when two filings overlap", async () => {
    const t = await redMainBoard();
    await t.heart.tick();
    // The first filing fails: the incident opens without its fix.
    const create = t.backend.createCard.bind(t.backend);
    t.backend.createCard = async () => {
      throw new Error("GitHub is down");
    };
    t.breakMain();
    await t.later();
    await t.later(16 * 60_000);
    expect(t.heart.mainHealth.incident("app", "web")?.fixCard).toBeNull();
    t.backend.createCard = create;
    const repo = t.project.repos[0];
    if (!repo) throw new Error("the project has no repository");
    await Promise.all([t.heart.fileMainFix(t.project, repo), t.heart.fileMainFix(t.project, repo)]);
    const fixes = [...t.backend.cards.values()].filter((c) => c.priorityCritical);
    expect(fixes).toHaveLength(1);
    expect(t.heart.mainHealth.incident("app", "web")?.fixCard).toBe(fixes[0]?.id);
  });

  it("says main is red when a bite finds no card because the fix is being filed", async () => {
    const t = await redMainBoard();
    await t.heart.tick();
    await t.create("APP-2", { writeScope: ["docs/**"] });
    t.backend.createCard = async () => {
      throw new Error("GitHub is down");
    };
    t.breakMain();
    await t.later();
    await t.later(16 * 60_000);
    expect(t.heart.mainHealth.incident("app", "web")?.fixCard).toBeNull();
    const refused = await t.heart.command("app", "bite");
    expect(refused).toContain("main of web is red");
    expect(refused).toContain("its critical fix is being filed");
    expect(refused).not.toContain("No card is ready");
  });

  it("says main is red when a bite finds no card because the fix is already running", async () => {
    const t = await redMainBoard();
    await t.heart.tick();
    await t.create("APP-2", { writeScope: ["docs/**"] });
    t.breakMain();
    await t.later();
    await t.later(16 * 60_000);
    const fix = t.backend.cards.get("app/FIX-1") as Card;
    t.backend.cards.set("app/FIX-1", { ...fix, status: "in_progress" });
    const refused = await t.heart.command("app", "bite");
    expect(refused).toContain("main of web is red");
    expect(refused).toContain("its critical fix FIX-1 runs first");
    expect(refused).not.toContain("No card is ready");
  });

  it("lets a fix card's bite take files reserved or at the shared-file limit", async () => {
    const t = await redMainBoard();
    await t.heart.tick();
    t.breakMain();
    await t.later();
    await t.later(16 * 60_000);
    // Another card holds the fix's files.
    t.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-7', ?, ?)",
      JSON.stringify([{ repo: "web", glob: "src/**" }]),
      new Date().toISOString(),
    );
    expect(await t.heart.command("app", "bite")).toContain("Next: FIX-1");
    await until(() => t.status("FIX-1") === "blocked");
    await t.heart.idle();
  });

  it("lets a fix card bitten by id take files reserved for an aged card", async () => {
    const t = await redMainBoard();
    await t.heart.tick();
    t.breakMain();
    await t.later();
    await t.later(16 * 60_000);
    // OLD-1, of another repository, also writes the fix's file; it waits for APP-7 and has aged: it reserves its files.
    await t.create("OLD-1", { repo: "api", writeScope: ["lib/a.ts", "web:src/broken.ts"] });
    t.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-7', ?, ?)",
      JSON.stringify([{ repo: "api", glob: "lib/**" }]),
      new Date().toISOString(),
    );
    for (let i = 0; i < 3; i++) t.heart.scopeWaits.round("app", new Map([["OLD-1", "waits for APP-7"]]));
    const cards = [...t.backend.cards.values()].filter((c) => c.project === "app");
    expect(t.heart.reservedReason(cards, "FIX-1", () => true)).toContain("reserved for OLD-1");

    expect(await t.heart.command("app", "bite", "FIX-1")).toContain("Next: FIX-1");
    await until(() => t.status("FIX-1") === "blocked");
    await t.heart.idle();
  });

  it("never merges a revert the user has not approved", async () => {
    const t = await redMainBoard();
    await t.heart.tick();
    t.breakMain();
    await t.later();
    await t.later(16 * 60_000);
    expect(await t.heart.command("app", "bite", "FIX-1")).toContain("Next: FIX-1");
    await t.fixFailed();
    await t.heart.idle();
    await t.later(5_000);
    await until(() => t.heart.mainHealth.incident("app", "web")?.revert?.state === "approving");

    // Main turns green by other means before the user approves: the revert stays open and unmerged.
    t.ci.clear();
    for (let i = 0; i < 3 && t.heart.mainHealth.incident("app", "web"); i++) await t.later();
    expect(t.heart.mainHealth.incident("app", "web")).toBeNull();
    await Promise.all(t.heart.reverting.values());
    await until(() => t.status("FIX-1") === "cancelled");
    const revert = t.backend.prs.find((p) => p.branch.startsWith("fix/FIX-1-revert-"));
    expect(revert?.merged).toBeFalsy();
    expect(t.heart.runner.pendingApprovals()).not.toContain("app/FIX-1");
    expect(t.status("FIX-1")).toBe("cancelled");
  });
});

describe("an origin that never answers (FIX-223)", () => {
  it("lets the tick complete once reading main times out", async () => {
    const t = await redMainBoard();
    const hang = join(t.root, "hang.sh");
    writeFileSync(hang, "#!/bin/sh\nexec sleep 60\n");
    chmodSync(hang, 0o755);
    git(t.code, "config", "remote.origin.uploadpack", hang);
    const timeout = mainRemote.timeoutMs;
    mainRemote.timeoutMs = 500;
    try {
      const started = Date.now();
      await t.heart.tick();
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(t.heart.mainHealth.get("app", "web")).toEqual({ phase: "green", sha: null });
    } finally {
      mainRemote.timeoutMs = timeout;
    }
  });
});
