import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";
import type { Heart } from "../heart";
import { triageRows } from "../heart/blocked-triage";

afterEach(stopHeart);

/**
 * Wait for blocked-card triage (#1278) to be done with the card's newest stop and take back the retry it scheduled:
 * these tests are about the stop itself and the digest, which lists a card only while no retry is pending.
 */
async function pastTriage(heart: Heart, card = "APP-1"): Promise<void> {
  const stop = heart.recovery.stops.list("app", card).at(-1)?.id;
  await until(() => triageRows(heart, "app", card).some((r) => r.stopId === stop && r.step === "done"));
  heart.recovery.clearPending("app", card);
}

describe("self-healing CI (HEART-29)", () => {
  const RED = "a".repeat(40);
  const FIX = "b".repeat(40);
  const run = (id: number, name: string, sha: string, conclusion: string | null) => ({
    id,
    name,
    sha,
    conclusion,
  });
  const FIX_ASK = "CI failed on the pull request at commit";

  /**
   * A card whose pull request goes red: `fix` answers each CI fix message (n from 1) and may write in the worktree.
   * The default branch holds a test file, src/a.test.ts.
   */
  async function redCard(fix: (cwd: string, n: number, text: string) => string) {
    let fixes = 0;
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        if (text.includes(FIX_ASK)) return fix(opts.cwd, ++fixes, text);
        return report("done");
      },
      writes: { "src/a.ts": "a\n" },
    });
    writeFileSync(join(env.code, "src/a.test.ts"), "test a\n");
    git(env.code, "add", "-A");
    git(env.code, "commit", "-qm", "test a");
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    const bite = async () => {
      await env.heart.command("app", "bite", "APP-1");
      await env.heart.idle();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const asked = () => env.fake.messages.filter((m) => m.text.includes(FIX_ASK)).map((m) => m.text);
    const stops = () =>
      env.backend.comments
        .filter((c) => c.card === "APP-1" && c.body.startsWith("### boros stopped this card"))
        .map((c) => c.body);
    return { ...env, project, bite, status, asked, stops };
  }

  const fixFile =
    (file = "src/fix.ts") =>
    (cwd: string, n: number) => {
      writeFileSync(join(cwd, file), `fix ${n}\n`);
      return report("done", { summary: "fixed the failing test" });
    };

  it("never merges while the pushed commit's checks have not appeared yet", async () => {
    // GitHub registers a commit's check runs a few seconds after the push: the first reads say "none".
    const t = await redCard(fixFile());
    t.backend.checkStates = ["none", "none", "failure", "success"];
    t.backend.jobRuns = [[run(1, "test", RED, "failure")], [run(2, "test", FIX, "success")]];
    await t.bite();
    expect(t.asked()).toHaveLength(1);
  });

  it("gives the fix message the failed job's masked log when its own check run has none (FIX-165)", async () => {
    const t = await redCard(fixFile());
    t.backend.checkStates = ["failure", "success"];
    t.backend.jobRuns = [[run(2, "test", RED, "failure")], [run(4, "test", FIX, "success")]];
    // No log for the check run of the earlier attempt; the branch's CI still has one.
    t.backend.failedJobLogs = [
      {
        job: "test",
        steps: [{ name: "Run tests", startedAt: null, completedAt: null }],
        log: "FAIL src/a.test.ts > earlier attempt\n##[error]exit 1",
      },
    ];
    await t.bite();
    expect(t.asked()[0]).toContain("### Failing CI log");
    expect(t.asked()[0]).toContain("FAIL src/a.test.ts > earlier attempt");
  });

  it("records every check run with its commit, conclusion and the failed tests from its log", async () => {
    const t = await redCard(fixFile());
    t.backend.checkStates = ["failure", "success"];
    t.backend.jobRuns = [
      [run(1, "lint", RED, "success"), run(2, "test", RED, "failure")],
      [run(3, "lint", FIX, "success"), run(4, "test", FIX, "success")],
    ];
    t.backend.logs.set(2, "2026-12-08T10:00:00.0000000Z  FAIL  src/a.test.ts > adds\nexit 1");
    await t.bite();
    expect(
      t.heart.runner.ci.runs("app", "APP-1").map((r) => [r.runId, r.sha, r.job, r.conclusion, r.failedTests]),
    ).toEqual([
      [1, RED, "lint", "success", []],
      [2, RED, "test", "failure", ["src/a.test.ts > adds"]],
      [3, FIX, "lint", "success", []],
      [4, FIX, "test", "success", []],
    ]);
  });

  it("sends the fang the failure log and merges once the failed jobs pass on its fix", async () => {
    const t = await redCard(fixFile());
    t.backend.checkStates = ["failure", "success"];
    t.backend.jobRuns = [[run(1, "test", RED, "failure")], [run(2, "test", FIX, "success")]];
    t.backend.logs.set(1, " FAIL  src/a.test.ts > adds\nAssertionError: expected 2 to be 3");
    await t.bite();
    expect(t.asked()).toHaveLength(1);
    expect(t.asked()[0]).toContain("AssertionError: expected 2 to be 3");
    expect(t.asked()[0]).toContain("`src/a.test.ts > adds`");
    expect(t.asked()[0]).toContain("# CI fix protocol");
    expect(t.status()).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.code, "show", `${branch}:src/fix.ts`)).toBe("fix 1\n");
  });

  it("does not merge when the jobs that failed did not pass on the fix commit", async () => {
    const t = await redCard(fixFile());
    t.backend.checkStates = ["failure", "success"];
    t.backend.jobRuns = [[run(1, "test", RED, "failure")], [run(2, "lint", FIX, "success")]];
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.stops().at(-1)).toContain("did not pass on the fix commit");
  });

  it("rejects a fix that modifies a test file of the default branch, counting it as a failed attempt", async () => {
    const t = await redCard((cwd, n) => {
      writeFileSync(join(cwd, n === 1 ? "src/a.test.ts" : "src/fix.ts"), "changed\n");
      return report("done");
    });
    t.backend.checkStates = ["failure", "success"];
    t.backend.jobRuns = [[run(1, "test", RED, "failure")], [run(2, "test", FIX, "success")]];
    await t.bite();
    expect(t.asked()).toHaveLength(2);
    expect(t.asked()[1]).toContain("Fix attempt 2 of 3");
    expect(t.asked()[1]).toContain("modifies or deletes test files of the default branch (src/a.test.ts)");
    expect(t.status()).toBe("done");
    const branch = t.backend.prs[0]?.branch ?? "";
    expect(git(t.code, "show", `${branch}:src/a.test.ts`)).toBe("test a\n");
  });

  it("reruns the failed jobs when the fang calls the failure unrelated, and a pass marks them flaky", async () => {
    const t = await redCard(() => report("done", { summary: "the registry timed out", unrelated: true }));
    t.backend.checkStates = ["failure", "success", "success"];
    t.backend.jobRuns = [[run(1, "test", RED, "failure")], [run(2, "test", RED, "success")]];
    t.backend.logs.set(1, "FAILED tests/test_api.py::test_login - Timeout");
    await t.bite();
    expect(t.backend.rerunRuns).toEqual([1]);
    expect(t.heart.runner.ci.isFlakyJob("app", "web", "test")).toBe(true);
    expect(t.heart.runner.ci.isFlakyTest("app", "web", "tests/test_api.py::test_login")).toBe(true);
    expect(t.status()).toBe("done");
  });

  it("returns the card to fixing when the failure called unrelated fails again on a rerun", async () => {
    const t = await redCard((cwd, n) =>
      n === 1 ? report("done", { summary: "not mine", unrelated: true }) : fixFile()(cwd, n),
    );
    t.backend.checkStates = ["failure", "failure", "success"];
    t.backend.jobRuns = [
      [run(1, "test", RED, "failure")],
      [run(2, "test", RED, "failure")],
      [run(3, "test", FIX, "success")],
    ];
    await t.bite();
    expect(t.asked()).toHaveLength(2);
    expect(t.asked()[1]).toContain("failed again when run once more on the same commit");
    expect(t.heart.runner.ci.isFlakyJob("app", "web", "test")).toBe(false);
    expect(t.status()).toBe("done");
  });

  it("reruns a failure of only known flaky jobs once instead of starting a fix", async () => {
    const t = await redCard(fixFile());
    t.heart.runner.ci.record("app", "web", "APP-0", "b", [
      { runId: 90, job: "e2e", sha: "c".repeat(40), conclusion: "failure", failedTests: [] },
      { runId: 91, job: "e2e", sha: "c".repeat(40), conclusion: "success", failedTests: [] },
    ]);
    t.backend.checkStates = ["failure", "success"];
    t.backend.jobRuns = [[run(10, "e2e", RED, "failure")], [run(11, "e2e", RED, "success")]];
    await t.bite();
    expect(t.backend.rerunRuns).toEqual([10]);
    expect(t.asked()).toHaveLength(0);
    expect(t.status()).toBe("done");
  });

  it("starts a fix when a known flaky job fails again on its one rerun", async () => {
    const t = await redCard(fixFile());
    t.heart.runner.ci.record("app", "web", "APP-0", "b", [
      { runId: 90, job: "e2e", sha: "c".repeat(40), conclusion: "failure", failedTests: [] },
      { runId: 91, job: "e2e", sha: "c".repeat(40), conclusion: "success", failedTests: [] },
    ]);
    t.backend.checkStates = ["failure", "failure", "success"];
    t.backend.jobRuns = [
      [run(10, "e2e", RED, "failure")],
      [run(11, "e2e", RED, "failure")],
      [run(12, "e2e", FIX, "success")],
    ];
    await t.bite();
    expect(t.backend.rerunRuns).toEqual([10]);
    expect(t.asked()).toHaveLength(1);
    expect(t.status()).toBe("done");
  });

  it("stops the card with the evidence after 3 failed fix attempts and puts it in the digest", async () => {
    const t = await redCard((cwd, n) => fixFile(`src/fix${n}.ts`)(cwd, n));
    t.backend.checkStates = ["failure", "failure", "failure", "failure"];
    t.backend.jobRuns = [1, 2, 3, 4].map((id) => [run(id, "test", `${id}`.repeat(40), "failure")]);
    t.backend.logs.set(4, " FAIL  src/a.test.ts > adds");
    await t.bite();
    expect(t.asked()).toHaveLength(3);
    expect(t.status()).toBe("blocked");
    expect(t.backend.prs[0]?.merged).toBe(false);
    const stop = t.stops().at(-1) ?? "";
    expect(stop).toContain("CI still fails after 3 fix attempts");
    expect(stop).toContain("**Cause:** `ci_failed`");
    expect(stop).toContain("`src/a.test.ts > adds`");
    await pastTriage(t.heart);
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
    const digest = await t.heart.digestOf("app");
    expect(digest.items.some((i) => i.kind === "failure" && i.ref === "APP-1")).toBe(true);
  });

  it("lets another card merge while a fix runs: the fix holds no merge lock", async () => {
    let fixedA = false;
    let hanging = false;
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        if (opts.cwd.endsWith("APP-1") && text.startsWith("Finish with the boros-report block")) {
          writeFileSync(join(opts.cwd, "src/a/fix.ts"), "fix\n");
          fixedA = true;
        }
        return report("done");
      },
      writes: (opts): Record<string, string> =>
        opts.cwd.endsWith("APP-1") ? { "src/a/a.ts": "a\n" } : { "src/b/b.ts": "b\n" },
      hang: (opts, text) => {
        if (!opts.cwd.endsWith("APP-1") || !text.includes(FIX_ASK)) return false;
        hanging = true;
        return true;
      },
    });
    // CI per card: the in-memory backend's own checks take no card.
    Object.assign(t.backend, {
      checks: async (...[, card]: Parameters<CardsBackend["checks"]>) =>
        card.id === "APP-1" && !fixedA ? "failure" : "success",
    });
    t.backend.checkRuns = async (_p, card) =>
      card.id === "APP-2"
        ? [run(3, "test", "d".repeat(40), "success")]
        : fixedA
          ? [run(2, "test", FIX, "success")]
          : [run(1, "test", RED, "failure")];
    const project = t.heart.projects.get("app");
    for (const [id, scope] of [
      ["APP-1", "src/a/**"],
      ["APP-2", "src/b/**"],
    ] as const)
      await t.backend.createCard(
        project,
        Card.parse({
          ...newCard(id, { writeScope: [scope] }),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status: "ready",
        }),
      );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => hanging);
    await t.heart.command("app", "bite", "APP-2");
    await until(() => t.backend.cards.get("app/APP-2")?.status === "done");
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("done");
    expect(t.backend.prs.find((p) => p.card === "APP-1")?.merged).toBe(false);
    await t.heart.sessions.interrupt(t.heart.runner.fangOf("app", "APP-1") ?? "");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  describe("quarantined flaky tests (FIX-139)", () => {
    const TEST = "tests/test_api.py::test_login";
    const OTHER = "tests/test_api.py::test_logout";
    const fails = (...tests: string[]) => tests.map((t) => `FAILED ${t} - Timeout`).join("\n");
    const DAY = 24 * 60 * 60_000;

    /** A red card with TEST already quarantined for 14 days, owned by an open FIX-1. */
    async function quarantinedCard(fix = fixFile()) {
      const t = await redCard(fix);
      await t.backend.createCard(
        t.project,
        Card.parse({
          ...newCard("FIX-1"),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status: "backlog",
        }),
      );
      const now = new Date();
      t.heart.runner.ci.quarantine("app", "web", TEST, "FIX-1", now, new Date(now.getTime() + 14 * DAY));
      const ownerNotes = () => t.backend.comments.filter((c) => c.card === "FIX-1").map((c) => c.body);
      return { ...t, ownerNotes };
    }

    it("quarantines a test that failed, then passed on the same commit, with an expiry and one owner card", async () => {
      const t = await redCard(() => report("done", { summary: "the API timed out", unrelated: true }));
      t.backend.checkStates = ["failure", "success", "success"];
      t.backend.jobRuns = [
        [run(1, "test-linux", RED, "failure"), run(2, "test-mac", RED, "failure")],
        [run(3, "test-linux", RED, "success"), run(4, "test-mac", RED, "success")],
      ];
      t.backend.logs.set(1, fails(TEST));
      t.backend.logs.set(2, fails(TEST));
      await t.bite();
      const owners = [...t.backend.cards.values()].filter((c) => c.title.startsWith("Flaky test:"));
      expect(owners.map((c) => c.title)).toEqual([`Flaky test: ${TEST}`]);
      const q = t.heart.runner.ci.quarantineOf("app", "web", TEST);
      expect(q?.owner).toBe(owners[0]?.id);
      expect(Date.parse(q?.expiresAt ?? "") - Date.now()).toBeGreaterThan(13 * DAY);
      expect(t.heart.runner.ci.isQuarantined("app", "web", TEST, new Date())).toBe(true);
      expect(t.status()).toBe("done");
    });

    it("runs a failure of only quarantined tests once more, and merges when it passes", async () => {
      const t = await quarantinedCard();
      t.backend.checkStates = ["failure", "success"];
      t.backend.jobRuns = [[run(10, "test", RED, "failure")], [run(11, "test", RED, "success")]];
      t.backend.logs.set(10, fails(TEST));
      await t.bite();
      expect(t.backend.rerunRuns).toEqual([10]);
      expect(t.asked()).toHaveLength(0);
      expect(t.status()).toBe("done");
      expect(t.backend.prs[0]?.merged).toBe(true);
    });

    it("does not block the card when only quarantined tests fail again, and tells the owner card", async () => {
      const t = await quarantinedCard();
      t.backend.checkStates = ["failure", "failure"];
      t.backend.jobRuns = [[run(10, "test", RED, "failure")], [run(11, "test", RED, "failure")]];
      t.backend.logs.set(10, fails(TEST));
      t.backend.logs.set(11, fails(TEST));
      await t.bite();
      expect(t.backend.rerunRuns).toEqual([10]);
      expect(t.asked()).toHaveLength(0);
      expect(t.status()).toBe("done");
      expect(t.backend.prs[0]?.merged).toBe(true);
      expect(t.ownerNotes()).toHaveLength(1);
      expect(t.ownerNotes()[0]).toContain("Flaky again in quarantine");
      expect(t.ownerNotes()[0]).toContain(TEST);
      expect(t.heart.runner.ci.quarantineOf("app", "web", TEST)?.failures).toBe(2);
    });

    it("blocks the card for ci_failed as before when a test outside quarantine fails too", async () => {
      const t = await quarantinedCard((cwd, n) => fixFile(`src/fix${n}.ts`)(cwd, n));
      t.backend.checkStates = ["failure", "failure", "failure", "failure"];
      t.backend.jobRuns = [1, 2, 3, 4].map((id) => [run(id, "test", `${id}`.repeat(40), "failure")]);
      for (const id of [1, 2, 3, 4]) t.backend.logs.set(id, fails(TEST, OTHER));
      await t.bite();
      expect(t.backend.rerunRuns).toEqual([]);
      expect(t.asked()).toHaveLength(3);
      expect(t.status()).toBe("blocked");
      expect(t.backend.prs[0]?.merged).toBe(false);
      expect(t.stops().at(-1)).toContain("**Cause:** `ci_failed`");
      expect(t.ownerNotes()).toEqual([]);
    });
  });
});
