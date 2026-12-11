import type { Card, CardStatus } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

const follow = {
  action: "create_cards",
  cards: [
    {
      id: "APP-?1",
      title: "Follow up APP-1",
      repo: "web",
      type: "feat",
      backlog: "near-term",
      description: "After APP-1.",
    },
  ],
};

/** A project with one card in `status`, and a head that answers "go" with `actions`. */
async function board(status: CardStatus, actions: unknown[], fields: Partial<Card> = {}) {
  const env = setup({
    respond: (_opts, text) => (text.endsWith("go") ? actions.map(block).join("\n") : "ok"),
  });
  const project = env.heart.projects.get("app");
  await env.backend.createCard(project, {
    ...newCard("APP-1"),
    project: "app",
    status,
    createdAt: "2026-12-08T00:00:00Z",
    ...(status === "backlog" ? { backlog: "near-term" } : {}),
    ...fields,
  } as Card);
  await env.heart.cards(project);
  const head = env.heart.head("app");
  const say = () => env.heart.chat(head.id, "go");
  const said = () =>
    env.heart.sessions
      .messages(head.id)
      .filter((m) => m.role === "system")
      .map((m) => m.text);
  const states = () =>
    env.db.all<{ state: string }>("SELECT state FROM head_actions ORDER BY rowid").map((r) => r.state);
  const card = (id: string) => env.backend.cards.get(`app/${id}`);
  const followUps = () => [...env.backend.cards.values()].filter((c) => c.title === "Follow up APP-1");
  return { ...env, project, say, said, states, card, followUps };
}

const close = { action: "close_card", card: "APP-1", commit: "abcdef1", reason: "fixed by hand" };
const cancel = { action: "cancel_card", card: "APP-1", reason: "not wanted" };
const rename = { action: "update_card", card: "APP-1", reason: "clearer", changes: { title: "Renamed" } };

describe("an action of a head message runs exactly once (FIX-132)", () => {
  it("runs a block written twice in one message once", async () => {
    const append = {
      action: "update_card",
      card: "APP-1",
      reason: "more",
      changes: { descriptionAppend: "Also this." },
    };
    const reply = { action: "close_card", card: "APP-9", commit: "abcdef1", reason: "x" };
    const t = await board("backlog", [append, follow, append, follow, reply, reply]);
    await t.say();
    expect(t.states()).toEqual(["done", "done", "failed"]);
    expect(t.card("APP-1")?.description?.match(/Also this\./g)).toHaveLength(1);
    expect(t.followUps()).toHaveLength(1);
    expect(t.said().filter((m) => m.startsWith("Updated APP-1"))).toHaveLength(1);
  });
});

describe("an action whose effect is already in place succeeds (FIX-132)", () => {
  it.each([
    ["close_card of a done card", "done" as const, close, "APP-1 is already done"],
    ["cancel_card of a cancelled card", "cancelled" as const, cancel, "APP-1 is already cancelled"],
  ])("reports %s as done and runs what depends on it", async (_name, status, action, result) => {
    const t = await board(status, [action, follow]);
    await t.say();
    expect(t.states()).toEqual(["done", "done"]);
    expect(t.said().some((m) => m.startsWith(result))).toBe(true);
    expect(t.said().some((m) => /failed|not run/.test(m))).toBe(false);
    expect(t.followUps()).toHaveLength(1);
    expect(t.heart.undoLog.list("app").map((e) => e.action)).not.toContain(action.action);
  });

  it.each([
    [
      "retry_card of a card already in Ready",
      "ready" as const,
      { action: "retry_card", card: "APP-1", reason: "again" },
    ],
    ["update_card of a done card that holds the changes", "done" as const, rename],
  ])("reports %s as done", async (_name, status, action) => {
    const t = await board(status, [action], { title: "Renamed" });
    await t.say();
    expect(t.states()).toEqual(["done"]);
    expect(t.said().some((m) => m.startsWith("APP-1 ") && m.includes("already"))).toBe(true);
    expect(t.card("APP-1")?.status).toBe(status);
  });

  it("reports a promotion sent again in a later message as done", async () => {
    const fields = { risk: "low", writeScope: ["src/**"], tokenBudget: 300_000, acceptance: ["It works."] };
    const promote = { action: "promote_card", card: "APP-1", fields };
    const t = await board("backlog", [promote]);
    await t.say();
    await t.say();
    expect(t.states()).toEqual(["done", "done"]);
    expect(t.said().some((m) => m.startsWith("APP-1 is already ready"))).toBe(true);
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["promote_card"]);
  });

  it("reports close_card as done when the card's own run merged it meanwhile", async () => {
    const closing = { ...close };
    const t = await board("in_progress", [closing, follow]);
    closing.commit = git(t.code, "rev-parse", "HEAD").trim();
    t.heart.running.set(
      "app/APP-1",
      Promise.resolve().then(() => t.heart.setCardStatus(t.project, t.card("APP-1") as Card, "done")),
    );
    await t.say();
    expect(t.states()).toEqual(["done", "done"]);
    expect(t.said().some((m) => m.startsWith("APP-1 is already done"))).toBe(true);
    expect(t.followUps()).toHaveLength(1);
  });

  it.each([
    ["cancel_card of a done card", "done" as const, cancel, "APP-1 is already done"],
    ["close_card of a cancelled card", "cancelled" as const, close, "APP-1 is already cancelled"],
    ["update_card of a done card with new changes", "done" as const, rename, "APP-1 is already done"],
  ])("still fails %s, whose effect is not in place", async (_name, status, action, why) => {
    const t = await board(status, [action, follow]);
    await t.say();
    // A cancellation runs after the message's other actions, so nothing waits behind it.
    expect(t.states()).toEqual(action === cancel ? ["done", "failed"] : ["failed", "not_run"]);
    expect(t.said().some((m) => m.includes(`failed: ${why}`))).toBe(true);
  });
});
