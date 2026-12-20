import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApprovalTrain } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { createApp } from "../server/app";

afterEach(stopHeart);

/** A card writing only its own file: cards never wait for each other's write scope. */
const own = (id: string, extra: Record<string, unknown> = {}) =>
  newCard(id, { writeScope: [`src/${id}.ts`], ...extra });

/** A card whose step is irreversible (boros#156): it publishes outside, so it waits for the user's approval. */
const publishing = (id: string, extra: Record<string, unknown> = {}) =>
  own(id, { title: `Publish ${id} to npm`, ...extra });

/** A heart whose head plans `cards`; each fang writes a file of its own, so no two cards change the same file. */
function planned(cards: unknown[], approvalBatchMs = 0, constitutionCard?: string) {
  const t = setup(
    {
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: (opts) => {
        const id = opts.cwd.split("/").at(-1);
        return id === constitutionCard
          ? { "brain/constitution.md": "# Constitution\n" }
          : { [`src/${id}.ts`]: "x\n" };
      },
    },
    undefined,
    { approvalBatchMs },
  );
  const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
  const notified = () => t.heart.notifier.list().filter((n) => n.event === "card.high_risk_approval");
  return { ...t, status, notified };
}

describe("approvals through the merge queue (FIX-57)", () => {
  it("lets an irreversible card wait for approval without holding an agent slot, then merges it with no further action", async () => {
    const t = planned([publishing("APP-1"), own("APP-2")]);
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "awaiting_approval");
    // The only slot is free while APP-1 waits: APP-2 runs and merges through the queue meanwhile.
    await t.heart.tick();
    await until(() => t.status("APP-2") === "done");
    expect(t.status("APP-1")).toBe("awaiting_approval");
    expect(t.heart.queue.view("app").waiting[0]?.note).toContain("publishes outside the project");
    expect(t.heart.queue.view("app").waiting.map((e) => e.card)).toEqual(["APP-1"]);

    expect(t.heart.approveBatch({ approve: [{ project: "app", card: "APP-1" }], drop: [] }).approved).toEqual(
      ["app/APP-1"],
    );
    await until(() => t.status("APP-1") === "done");
    expect(t.backend.prs.every((p) => p.merged)).toBe(true);
    expect(t.heart.runner.approve("app", "APP-1")).toBe(false);
    expect(t.heart.runner.drop("app", "APP-1", "ready", "too late")).toBe(false);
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
    const t = planned([publishing("APP-1"), publishing("APP-2"), publishing("APP-3")], 60_000);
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
    const t = planned([publishing("APP-1")]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.status("APP-1") === "awaiting_approval");
    t.heart.approveBatch({ approve: [], drop: [{ project: "app", card: "APP-1", to: "cancelled" }] });
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("cancelled");
    expect(t.backend.prs[0]).toMatchObject({ merged: false });
  });

  it("serves the Approvals page and approves a batch only with biometric confirmation", async () => {
    const t = planned([publishing("APP-1")]);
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
    const t = planned([publishing("APP-1")]);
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

describe("only an irreversible step waits for the user (boros#156)", () => {
  it("requires a new approval when a CI fix changes the files of an irreversible card", async () => {
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [publishing("APP-1", { writeScope: ["src/**"] })] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        if (text.includes("CI failed on the pull request at commit"))
          writeFileSync(join(opts.cwd, "src/fix.ts"), "fix\n");
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    t.backend.checkStates = ["failure", "success"];
    t.backend.jobRuns = [
      [{ id: 1, name: "test", sha: "a".repeat(40), conclusion: "failure" }],
      [{ id: 2, name: "test", sha: "b".repeat(40), conclusion: "success" }],
    ];
    await createCards(t.heart, []);
    expect(t.heart.runner.approve("app", "APP-1")).toBe(false);
    await t.heart.command("app", "bite");
    for (const attempt of [1, 2]) {
      await until(
        () =>
          t.heart.runner.awaitingApproval("app", "APP-1") &&
          t.backend.comments.filter((c) => c.body.includes("waits for you because it publishes")).length ===
            attempt,
      );
      expect(t.backend.prs[0]?.merged).toBe(false);
      expect(t.heart.runner.approve("app", "APP-1")).toBe(true);
    }
    await t.heart.idle();
    expect(t.backend.prs[0]?.merged).toBe(true);
  });

  it("waits for the user on an irreversible card and names which step it is", async () => {
    const t = planned(
      [
        publishing("APP-1"),
        own("APP-2", { title: "Delete the archived user data of APP-2" }),
        own("APP-3", { title: "Buy a plan of the hosted CI for APP-3" }),
        newCard("APP-4", { title: "Reword the Constitution", writeScope: ["brain/constitution.md"] }),
      ],
      0,
      "APP-4",
    );
    t.settings.update({ quality: { approvalRisks: [] } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    const ids = ["APP-1", "APP-2", "APP-3", "APP-4"];
    await until(() => ids.every((id) => t.status(id) === "awaiting_approval"), 100_000);
    await t.heart.command("app", "bask");
    const reason = (id: string) =>
      t.backend.comments.find((c) => c.card === id && c.body.startsWith("### Waiting for your approval"))
        ?.body;
    expect(reason("APP-1")).toContain("waits for you because it publishes outside the project");
    expect(reason("APP-2")).toContain("waits for you because it deletes data");
    expect(reason("APP-3")).toContain("waits for you because it spends money");
    expect(reason("APP-4")).toContain(
      "waits for you because it changes the Constitution (brain/constitution.md)",
    );
    t.heart.approveBatch({ approve: ids.map((card) => ({ project: "app", card })), drop: [] });
    await t.heart.idle();
    expect(ids.map(t.status)).toEqual(["done", "done", "done", "done"]);
  });

  it("merges every other card without waiting, whatever its risk and quality.approvalRisks", async () => {
    const t = planned([
      own("APP-1", { risk: "low" }),
      own("APP-2", { risk: "medium" }),
      own("APP-3", { risk: "high", writeScope: ["src/APP-3.ts", "brain/**"] }),
    ]);
    t.settings.update({ quality: { approvalRisks: ["low", "medium", "high"] } });
    const statuses: string[] = [];
    const setStatus = t.backend.setStatus.bind(t.backend);
    t.backend.setStatus = async (...args: Parameters<typeof setStatus>) => {
      statuses.push(args[2]);
      return await setStatus(...args);
    };
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => ["APP-1", "APP-2", "APP-3"].every((id) => t.status(id) === "done"), 100_000);
    await t.heart.idle();
    expect(statuses).not.toContain("awaiting_approval");
    expect(t.heart.notifier.list().filter((n) => n.event === "card.high_risk_approval")).toEqual([]);
    expect(t.backend.comments.some((c) => c.body.startsWith("### Waiting for your approval"))).toBe(false);
  });
});
