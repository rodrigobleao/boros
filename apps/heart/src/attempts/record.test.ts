import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import type { FakeScript } from "../runtimes/fake";
import { cardHistory } from "./history";
import { CardAttempts, reviewReason } from "./record";

afterEach(stopHeart);

const changes = `\`\`\`boros-verdict\n${JSON.stringify({
  verdict: "changes",
  findings: [
    { severity: "blocking", file: "src/a.ts", summary: "the token never expires", evidence: "src/a.ts:1" },
  ],
})}\n\`\`\``;

/** One ready card on a heart with fake agents: `respond` answers by default with an approval and a done report. */
async function oneCard(script: FakeScript = {}, title = "Card APP-1") {
  const t = setup({
    respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
    writes: { "src/a.ts": "a\n" },
    ...script,
  });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({
      ...newCard("APP-1", { title }),
      project: "app",
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
    }),
  );
  const attempts = () => new CardAttempts(t.db).list("app", "APP-1");
  const bite = async () => {
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
  };
  const sessions = (kind: "fang" | "chew") =>
    t.db
      .all<{ id: string }>(
        "SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = ? ORDER BY rowid",
        kind,
      )
      .map((s) => s.id);
  return { ...t, project, attempts, bite, sessions };
}

describe("the attempt a card run records (HEART-145)", () => {
  it("records a merged run once, with its times and its fang and chew sessions", async () => {
    const t = await oneCard();
    await t.bite();

    const [attempt, ...others] = t.attempts();
    expect(others).toEqual([]);
    expect(attempt).toMatchObject({
      outcome: "merged",
      reason: "Merged into the default branch.",
      fangSessions: t.sessions("fang"),
      chewSessions: t.sessions("chew"),
    });
    expect(attempt?.fangSessions).toHaveLength(1);
    expect(attempt?.chewSessions).toHaveLength(1);
    expect(Date.parse(attempt?.endedAt ?? "")).toBeGreaterThanOrEqual(Date.parse(attempt?.startedAt ?? ""));
  });

  it("records a blocked run with why it is blocked", async () => {
    const t = await oneCard({ writes: { "docs/x.md": "x\n" } });
    await t.bite();

    expect(t.attempts()).toMatchObject([
      { outcome: "blocked", reason: "Changed files outside the write scope: docs/x.md" },
    ]);
  });

  it("records a review that still requests changes with its main findings", async () => {
    const t = await oneCard({
      respond: (opts) => (opts.level === "investigator" ? changes : report("done")),
    });
    t.settings.update({ quality: { maxReviewRounds: 1 } });
    await t.bite();

    const [attempt] = t.attempts();
    expect(attempt?.outcome).toBe("review_changes");
    expect(attempt?.reason).toContain("Review still requests changes");
    expect(attempt?.reason).toContain("the token never expires");
    expect(attempt?.chewSessions).toEqual(t.sessions("chew"));
  });

  it("records a merge conflict", async () => {
    let code = "";
    const t = await oneCard({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        // The default branch takes the same file while the fang works.
        if (text.startsWith("Implement this card now")) {
          writeFileSync(join(code, "src/a.ts"), "theirs\n");
          git(code, "add", "-A");
          git(code, "commit", "-qm", "feat(APP-9): theirs");
        }
        return report("done");
      },
    });
    code = t.code;
    await t.bite();

    const [attempt] = t.attempts();
    expect(attempt?.outcome).toBe("conflict");
    expect(attempt?.reason).toMatch(/conflict/i);
  });

  it("records a crash with its error, which the card's history shows", async () => {
    const t = await oneCard();
    Object.assign(t.backend, {
      openPullRequest: async () => {
        throw new Error("GitHub said no");
      },
    });
    await t.bite();

    expect(t.attempts()).toMatchObject([{ outcome: "crash", reason: "The run crashed: GitHub said no" }]);
    expect(cardHistory(t.db, "app", "APP-1").attempts[0]).toMatchObject({
      outcome: "blocked",
      reason: "The run crashed: GitHub said no",
    });
  });

  it("records a run parked until the quota resets", async () => {
    const reset = new Date(Date.now() + 48 * 3_600_000).toISOString();
    const t = await oneCard({
      quota: (opts) => (opts.level === "executor" ? { resetsAt: reset } : undefined),
    });
    await t.bite();

    const [attempt] = t.attempts();
    expect(attempt?.outcome).toBe("quota");
    expect(attempt?.reason).toContain("quota is used up until");
    expect(attempt?.fangSessions).toEqual(t.sessions("fang"));
  });

  it("records a cancelled run with why", async () => {
    const t = await oneCard({ hang: (opts) => opts.level === "executor" });
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.sessions("fang").length === 1 && t.fake.messages.length > 0);
    t.heart.runner.cancel("app", "APP-1", "Not wanted any more.");
    await t.heart.idle();

    expect(t.attempts()).toMatchObject([{ outcome: "cancelled", reason: "Not wanted any more." }]);
  });

  it("goes on with the same attempt when a restarted heart merges an approved card", async () => {
    const t = await oneCard({}, "Publish the package to npm");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.runner.awaitingApproval("app", "APP-1"));
    expect(t.attempts()).toMatchObject([{ outcome: null, endedAt: null }]);
    const startedAt = t.attempts()[0]?.startedAt;

    t.heart.sessions.detach();
    t.heart.stop();
    const restarted = new Heart(t.heart.d);
    replaceHeart(restarted);
    await restarted.recover();
    await until(() => restarted.runner.awaitingApproval("app", "APP-1"));
    restarted.runner.approve("app", "APP-1");
    await restarted.idle();

    expect(t.attempts()).toMatchObject([{ outcome: "merged", startedAt }]);
  });
});

describe("recorded attempts", () => {
  it("closes an attempt no run continues when its card is cancelled", async () => {
    const t = await oneCard();
    const attempts = new CardAttempts(t.db);
    attempts.begin("app", "APP-1");

    t.heart.runner.cancel("app", "APP-1", "Dropped by the user.");

    expect(t.attempts()).toMatchObject([{ outcome: "cancelled", reason: "Dropped by the user." }]);
  });

  it("leaves a held run's attempt unfinished for the run that continues it", async () => {
    const t = await oneCard();
    const attempts = new CardAttempts(t.db);
    attempts.begin("app", "APP-1");
    attempts.close("app", "APP-1", "held");
    attempts.begin("app", "APP-1");

    expect(t.attempts()).toMatchObject([{ outcome: null, endedAt: null }]);
  });

  it("keeps two sentences of a reason and masks its secrets", async () => {
    const t = await oneCard();
    const attempts = new CardAttempts(t.db);
    attempts.begin("app", "APP-1");
    attempts.note("app", "APP-1", "blocked", `Push refused for ghp_${"a".repeat(36)}.\nTwice. Thrice.`);
    attempts.close("app", "APP-1", "blocked");

    expect(t.attempts()[0]?.reason).toBe("Push refused for [REDACTED GITHUB TOKEN]. Twice.");
  });

  it("names only the first review findings and counts the rest", () => {
    expect(reviewReason(3, ["a. detail", "b", "c", "d"])).toBe(
      "Review still requests changes after 3 rounds: a; b; c (and 1 more).",
    );
  });
});
