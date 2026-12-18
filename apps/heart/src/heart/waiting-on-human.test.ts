import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, chatSays, newCard, setup, stopHeart, until } from "../../test/heart-setup";
import { WAITING_ACTED } from "./waiting-on-human";

afterEach(stopHeart);

const MINUTE = 60_000;
const WAKE = "Waiting on a human (HEART-155)";
const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

/** A heart on a clock the test moves, with APP-1 in `status` and the project's head open. */
async function waiting(status: Card["status"], headAnswer = "ok") {
  let clock = new Date("2026-12-11T10:00:00.000Z");
  const heard: string[] = [];
  const t = setup(
    {
      respond: (opts, text) => {
        if (opts.level !== "planner") return approve;
        if (!text.includes(WAKE)) return "ok";
        heard.push(text);
        return headAnswer;
      },
    },
    undefined,
    { now: () => clock },
  );
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-11T00:00:00Z", status }),
  );
  await t.heart.cards(project);
  const head = t.heart.head("app");
  const later = async (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    await t.heart.tick();
    await t.heart.autopilot.settled();
  };
  const notes = () =>
    t.db.all<{ title: string; detail: string }>(
      "SELECT title, detail FROM digest_items WHERE project = 'app' AND kind = 'note' AND ref LIKE 'waiting-on-human:%' ORDER BY rowid",
    );
  return { ...t, project, head, heard, later, notes };
}

describe("waiting on a human in the heart (HEART-155)", () => {
  it("wakes the head of a card blocked for 15 minutes with the stop reason, the recovery plan and what it waits for", async () => {
    const t = await waiting(
      "blocked",
      block({ action: "retry_card", card: "APP-1", reason: "the helper exists now" }),
    );
    t.heart.recovery.record("app", "APP-1", "fang_blocked", "the migration helper is missing", {
      kind: "digest",
      why: "its one automatic retry is used up",
    });
    await t.later(0);
    await t.later(14 * MINUTE);
    expect(t.heard).toEqual([]);
    await t.later(MINUTE);
    await until(() => t.notes().length > 0);
    expect(t.heard).toHaveLength(1);
    const brief = t.heard[0] ?? "";
    expect(brief).toContain("APP-1 (blocked)");
    expect(brief).toContain("Stop reason: cause fang_blocked: the migration helper is missing");
    expect(brief).toContain("Recovery plan: no automatic retry (its one automatic retry is used up)");
    expect(brief).toContain("Waits for: a person to retry, rewrite, split or cancel it");
    expect(chatSays(t.heart, t.head.id, WAKE)).toBe(true);
    // The digest lists what the head did about it.
    expect(t.notes()).toMatchObject([{ title: "Waiting on a human: APP-1" }]);
    expect(t.notes()[0]?.detail).toMatch(/The head did: U-\d+ retry_card APP-1/);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
  });

  it("acts on a case once, not every tick", async () => {
    const t = await waiting("blocked");
    t.heart.recovery.record("app", "APP-1", "fang_blocked", "stuck", {
      kind: "digest",
      why: "no retry left",
    });
    await t.later(0);
    await t.later(15 * MINUTE);
    await until(() => t.notes().length > 0);
    for (let i = 0; i < 3; i++) await t.later(MINUTE);
    await t.heart.idle();
    expect(t.heard).toHaveLength(1);
    expect(t.notes()).toHaveLength(1);
    expect(t.notes()[0]?.detail).toContain("The head took no card action.");
  });

  it("files a FIX card when the heart is the cause", async () => {
    const t = await waiting("ready");
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
    });
    // The scheduler's bug: the Ready card never starts, and nothing explains why.
    t.heart.economy.next = () => null;
    t.heart.launch = () => {};
    t.heart.economy.setEat("app", "eating", null);
    await t.later(0);
    await t.later(15 * MINUTE);
    const filed = () =>
      [...t.backend.cards.values()].filter(
        (c) => c.project === "boros" && c.title.includes("waiting-on-human"),
      );
    await until(() => filed().length > 0);
    expect(filed()).toMatchObject([
      { type: "fix", writeScope: ["apps/heart/src/heart/waiting-on-human.ts"] },
    ]);
    expect(t.heard[0]).toContain("the heart is the cause");
  });
});

describe("waiting on a human never changes the user's eat state (FIX-232)", () => {
  it("replays 2026-12-11 19:50: an idle project with Ready cards and a quota pause gets no case and no eat", async () => {
    // boros-prey: its eat ended by itself on 2026-12-05 and the user left it off; Ready cards and a used-up quota.
    const t = await waiting("ready", block({ action: "eat", reason: "Ready cards wait" }));
    t.heart.economy.setEat("app", "idle", null);
    t.db.run("UPDATE eats SET started_at = ? WHERE project = 'app'", "2026-12-05T14:00:00.000Z");
    t.heart.usage.onRateLimit(t.heart.economy.runtime(), {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 1,
      resetsAt: "2026-12-12T01:00:00.000Z",
      rejected: true,
      source: "refusal",
    });
    // 19:50 in the user's zone (UTC-3).
    await t.later(Date.parse("2026-12-11T22:50:00.000Z") - Date.parse("2026-12-11T10:00:00.000Z"));
    for (let i = 0; i < 4; i++) await t.later(15 * MINUTE);
    await t.heart.idle();
    // No case was claimed, so none was acted on.
    expect(t.db.all("SELECT key FROM kv WHERE key LIKE ?", `${WAITING_ACTED}%`)).toEqual([]);
    expect(t.heard).toEqual([]);
    expect(t.notes()).toEqual([]);
    expect(t.heart.economy.eatState("app").state).toBe("idle");
  });

  it.each([
    ["idle", null],
    ["basked", "bask"],
  ] as const)(
    "raises nothing for a project whose eat is %s with Ready cards and nothing running",
    async (_, reason) => {
      const t = await waiting("ready", block({ action: "eat", reason: "Ready cards wait" }));
      if (reason) t.heart.economy.setEat("app", "paused", reason);
      await t.later(0);
      for (let i = 0; i < 4; i++) await t.later(15 * MINUTE);
      await t.heart.idle();
      expect(t.heard).toEqual([]);
      expect(t.notes()).toEqual([]);
      expect(t.heart.economy.eatState("app").state).toBe(reason ? "paused" : "idle");
    },
  );

  it("raises nothing for an eat boros paused for quota while the window is used up", async () => {
    const t = await waiting("ready");
    t.heart.usage.onRateLimit(t.heart.economy.runtime(), {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 1,
      resetsAt: "2026-12-11T20:00:00.000Z",
      rejected: true,
      source: "refusal",
    });
    t.heart.economy.setEat("app", "paused", "usage");
    await t.later(0);
    for (let i = 0; i < 4; i++) await t.later(15 * MINUTE);
    await t.heart.idle();
    expect(t.heard).toEqual([]);
    expect(t.notes()).toEqual([]);
    // Five ticks of a full heart take about a minute on a loaded machine: leave headroom over the 60 s default.
  }, 180_000);

  it("refuses the eat a head sends on the detector's wake-up, as an operator action or a command", async () => {
    const t = await waiting(
      "blocked",
      [
        block({ action: "eat", reason: "the project should run" }),
        block({ action: "run_command", command: "eat" }),
      ].join("\n"),
    );
    t.heart.economy.setEat("app", "paused", "bask");
    t.heart.recovery.record("app", "APP-1", "fang_blocked", "stuck", {
      kind: "digest",
      why: "no retry left",
    });
    await t.later(0);
    await t.later(15 * MINUTE);
    await until(() => t.notes().length > 0);
    await t.heart.idle();
    expect(t.heard).toHaveLength(1);
    expect(t.heart.economy.eatState("app")).toEqual({ state: "paused", reason: "bask" });
    expect(
      chatSays(t.heart, t.head.id, "eat refused: a head may eat app only when the user asks for it"),
    ).toBe(true);
    expect(chatSays(t.heart, t.head.id, "- eat: a head may eat app only when the user asks for it")).toBe(
      true,
    );
  });

  it("refuses the resume a head sends on the detector's wake-up", async () => {
    const t = await waiting(
      "blocked",
      block({ action: "resume_quota", reason: "the window may have reset" }),
    );
    t.heart.economy.setEat("app", "paused", "usage");
    t.heart.recovery.record("app", "APP-1", "fang_blocked", "stuck", {
      kind: "digest",
      why: "no retry left",
    });
    await t.later(0);
    await t.later(15 * MINUTE);
    await until(() => t.notes().length > 0);
    await t.heart.idle();
    expect(t.heart.economy.eatState("app")).toEqual({ state: "paused", reason: "usage" });
    expect(
      chatSays(t.heart, t.head.id, "resume_quota refused: a head may resume app only when the user asks"),
    ).toBe(true);
  });

  it("lets the head eat when the user asks for it in that chat", async () => {
    const t = setup({
      respond: (opts, text) =>
        opts.level === "planner" && text.endsWith("please eat app")
          ? block({ action: "eat", reason: "the user asked" })
          : "ok",
    });
    t.heart.economy.setEat("app", "paused", "bask");
    await t.heart.chat(t.heart.head("app").id, "please eat app");
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["eat"]);
  });
});
