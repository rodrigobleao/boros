import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { CiJob } from "../ci/classify";
import type { CardsBackend } from "../core/backend";

afterEach(stopHeart);

const FIX_ASK = "CI failed on the pull request at commit";
const sha = (c: string) => c.repeat(40);
const failed = (id: number, c: string) => ({ id, name: "test", sha: sha(c), conclusion: "failure" });

describe("a real CI failure taken for a flaky job (FIX-250)", () => {
  it("gives the fang its CI-fix turn once a known flaky job has failed again after the re-run cap", async () => {
    let fixes = 0;
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        if (text.includes(FIX_ASK)) {
          fixes++;
          writeFileSync(join(opts.cwd, "src", `fix-${fixes}.ts`), `fix ${fixes}\n`);
        }
        return report("done");
      },
      writes: { "src/a.ts": "a\n" },
    });
    const project = t.heart.projects.get("app");
    // "test" is known flaky: it failed, then passed on the same commit.
    t.heart.runner.ci.record("app", "web", "APP-0", "b0", [
      { runId: 90, job: "test", sha: sha("0"), conclusion: "failure", failedTests: [] },
      { runId: 91, job: "test", sha: sha("0"), conclusion: "success", failedTests: [] },
    ]);
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    t.backend.checkStates = Array(40).fill("failure");
    t.backend.jobRuns = Array.from({ length: 40 }, (_, i) => [
      failed(i + 1, "abcdef"[Math.floor(i / 2) % 6] ?? "a"),
    ]);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect({ fixes, reruns: t.backend.rerunRuns.length }).toEqual({ fixes: 3, reruns: 2 });
  });

  it("re-reads CI and moves on when a re-run never shows up past its deadline, on the injected clock", async () => {
    let now = new Date("2026-12-11T10:00:00.000Z");
    const t = setup(
      {
        respond: (opts, text) => {
          if (opts.level === "investigator") return approve;
          if (text.includes(FIX_ASK)) return report("done", { summary: "not my change", unrelated: true });
          return report("done");
        },
        writes: { "src/a.ts": "a\n" },
      },
      undefined,
      { now: () => now },
    );
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-11T00:00:00Z", status: "ready" }),
    );
    t.backend.checkStates = Array(40).fill("failure");
    // The re-run is never registered: the failed run stays on the list, and every read moves the clock on.
    const read: CardsBackend["checkRuns"] = async () => {
      now = new Date(now.getTime() + 20 * 60_000);
      return [failed(7, "a")];
    };
    Object.assign(t.backend, { checkRuns: read });
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.backend.rerunRuns).toContain(7);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
  });

  it("runs cancelled jobs again, and the aggregate job red only because of them, without an incident or a fix", async () => {
    const t = setup({
      respond: (opts, text) => {
        if (text.includes(FIX_ASK)) throw new Error("the fang must not be asked to fix cancelled jobs");
        return opts.level === "investigator" ? approve : report("done");
      },
      writes: { "src/a.ts": "a\n" },
    });
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-11T00:00:00Z", status: "ready" }),
    );
    const job = (name: string, conclusion: string, steps: number): CiJob => ({
      name,
      run: 1,
      attempt: 1,
      status: "completed",
      conclusion,
      steps,
      failedSteps: conclusion === "failure" ? ["Check results"] : [],
      messages: [],
      failures: [],
    });
    t.backend.ciRecords.set("feat/APP-1-card-app-1", {
      sha: sha("c"),
      startedAt: "2026-12-11T10:00:00Z",
      jobs: [job("unit (1/2)", "cancelled", 0), job("unit (2/2)", "cancelled", 4), job("ci", "failure", 3)],
    });
    t.backend.checkStates = ["failure", "success", "success"];
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.backend.reruns).toContain("feat/APP-1-card-app-1");
    expect(t.heart.ciHealth.incident("app")).toBeNull();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });
});
