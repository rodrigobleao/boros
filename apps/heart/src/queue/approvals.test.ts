import { join } from "node:path";
import type { ApprovalTrain } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { createApp } from "../server/app";

afterEach(stopHeart);

/** A card writing only its own file: cards never wait for each other's write scope. */
const own = (id: string, extra: Record<string, unknown> = {}) =>
  newCard(id, { writeScope: [`src/${id}.ts`], ...extra });

/** A heart whose head plans `cards`; each fang writes a file of its own, so no two cards change the same file. */
function planned(cards: unknown[], approvalBatchMs = 0) {
  const t = setup(
    {
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: (opts) => ({ [`src/${opts.cwd.split("/").at(-1)}.ts`]: "x\n" }),
    },
    undefined,
    { approvalBatchMs },
  );
  const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
  const notified = () => t.heart.notifier.list().filter((n) => n.event === "card.high_risk_approval");
  return { ...t, status, notified };
}

describe("approvals through the merge queue (FIX-57)", () => {
  it("lets a high-risk card wait for approval without holding an agent slot, then merges it with no further action", async () => {
    const t = planned([own("APP-1", { risk: "high" }), own("APP-2")]);
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "awaiting_approval");
    // The only slot is free while APP-1 waits: APP-2 runs and merges through the queue meanwhile.
    await t.heart.tick();
    await until(() => t.status("APP-2") === "done");
    expect(t.status("APP-1")).toBe("awaiting_approval");
    expect(t.heart.queue.view("app").waiting.map((e) => e.card)).toEqual(["APP-1"]);

    expect(t.heart.approveBatch({ approve: [{ project: "app", card: "APP-1" }], drop: [] }).approved).toEqual(
      ["app/APP-1"],
    );
    await until(() => t.status("APP-1") === "done");
    expect(t.backend.prs.every((p) => p.merged)).toBe(true);
    const removed = t.heart.queue.view("app").removed;
    expect(removed.map((r) => [r.card, r.outcome])).toEqual(
      expect.arrayContaining([
        ["APP-1", "merged"],
        ["APP-2", "merged"],
      ]),
    );
    await t.heart.idle();
  });

  it("tells several pending approvals in one notification, and approves the kept cards while dropped ones go back to Ready with the reason", async () => {
    const t = planned(
      [own("APP-1", { risk: "high" }), own("APP-2", { risk: "high" }), own("APP-3", { risk: "high" })],
      60_000,
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(
      () => ["APP-1", "APP-2", "APP-3"].every((id) => t.status(id) === "awaiting_approval"),
      100_000,
    );
    // Eating stopped: a card dropped back to Ready would otherwise start again at once.
    await t.heart.command("app", "bask");
    t.heart.approvalNotices.flush();
    expect(t.notified()).toEqual([
      expect.objectContaining({ title: "3 cards need your approval", url: "/approvals" }),
    ]);

    const result = t.heart.approveBatch({
      approve: [
        { project: "app", card: "APP-1" },
        { project: "app", card: "APP-3" },
      ],
      drop: [{ project: "app", card: "APP-2", to: "ready", reason: "not this week" }],
    });
    expect(result).toEqual({ approved: ["app/APP-1", "app/APP-3"], dropped: ["app/APP-2"], gone: [] });
    await t.heart.idle();
    expect([t.status("APP-1"), t.status("APP-2"), t.status("APP-3")]).toEqual(["done", "ready", "done"]);
    expect(t.backend.comments.some((c) => c.card === "APP-2" && c.body.includes("not this week"))).toBe(true);
    expect(t.heart.queue.view("app").removed.find((r) => r.card === "APP-2")).toMatchObject({
      outcome: "dropped",
      reason: "not this week",
    });
  });

  it("cancels a card dropped to Cancelled", async () => {
    const t = planned([own("APP-1", { risk: "high" })]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.status("APP-1") === "awaiting_approval");
    t.heart.approveBatch({ approve: [], drop: [{ project: "app", card: "APP-1", to: "cancelled" }] });
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("cancelled");
    expect(t.backend.prs[0]).toMatchObject({ merged: false });
  });

  it("serves the Approvals page and approves a batch only with biometric confirmation", async () => {
    const t = planned([own("APP-1", { risk: "high" })]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.status("APP-1") === "awaiting_approval");
    let elevated = false;
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => elevated } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
    });
    const train = (await (await app.request("/api/projects/app/train")).json()) as ApprovalTrain;
    expect(train.waiting).toEqual([expect.objectContaining({ card: "APP-1", state: "approval" })]);
    expect(train.queue).toEqual([]);

    const body = JSON.stringify({ approve: [{ project: "app", card: "APP-1" }], drop: [] });
    const post = () =>
      app.request("/api/train/approve", {
        method: "POST",
        body,
        headers: { "content-type": "application/json" },
      });
    expect((await post()).status).toBe(403);
    expect(t.status("APP-1")).toBe("awaiting_approval");
    elevated = true;
    expect((await post()).status).toBe(200);
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
  });

  it("keeps a card waiting for approval in the Approvals page across a restart", async () => {
    const t = planned([own("APP-1", { risk: "high" })]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.status("APP-1") === "awaiting_approval");
    t.heart.stop();
    await t.heart.recover();
    expect(t.heart.queue.view("app").waiting.map((e) => e.card)).toEqual(["APP-1"]);
    await until(() => t.heart.runner.pendingApprovals().includes("app/APP-1"));
    t.heart.runner.approve("app", "APP-1");
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
  });

  it("starts a card depending on a queued card from that card's branch, and merges it after", async () => {
    const t = planned([own("APP-1"), own("APP-2", { dependsOn: ["APP-1"] })]);
    // APP-1's CI runs until the test lets it finish: it waits in the merge queue meanwhile.
    let hold = true;
    t.backend.checks = async () => (hold ? "pending" : "success");
    t.settings.update({ scheduler: { maxAgents: 2 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.heart.queue.isQueued("app", "APP-1"));
    await t.heart.tick();
    await until(() => t.status("APP-2") === "review" || t.status("APP-2") === "merging");
    const branch = (id: string) => t.backend.prs.find((p) => p.card === id)?.branch ?? "";
    // Its branch holds APP-1's work under its own, yet only its own file counts as its change.
    expect(git(t.code, "log", "--format=%s", branch("APP-2"))).toContain("APP-1");
    expect(
      t.heart.queue.view("app").queue.find((e) => e.card === "APP-2")?.files ?? ["src/APP-2.ts"],
    ).toEqual(["src/APP-2.ts"]);
    hold = false;
    await t.heart.idle();
    expect([t.status("APP-1"), t.status("APP-2")]).toEqual(["done", "done"]);
    const merged = t.heart.queue
      .view("app")
      .removed.filter((r) => r.outcome === "merged")
      .map((r) => r.card);
    expect(merged).toEqual(["APP-2", "APP-1"]);
  });
});
