import { afterEach, describe, expect, it } from "vitest";
import { approve, report, setup, stopHeart } from "../../test/heart-setup";
import type { InspectorTool } from "../inspector/types";

afterEach(stopHeart);

const idea = (id: string) => ({
  id,
  title: `Idea ${id}`,
  repo: "web",
  type: "feat",
  backlog: "near-term",
  description: "What it is about.",
});

/** A head the fake runtime started: the tools it was given, called as its model would. */
async function headTools() {
  const env = setup({
    respond: (opts) =>
      opts.level === "planner"
        ? "ok"
        : opts.level === "investigator"
          ? approve
          : report("done", { lessons: [] }),
  });
  const head = env.heart.head("app");
  await env.heart.chat(head.id, "hello");
  const opts = env.fake.sessions.find((o) => o.level === "planner");
  const tools = opts?.inspector ?? [];
  const call = async (name: string, input: unknown): Promise<string> => {
    const tool: InspectorTool | undefined = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`the head was not given ${name}`);
    return tool.handler(input);
  };
  return { ...env, head, tools, call };
}

describe("head actions as tools", () => {
  it("gives a head its action's result in the turn, and a second tool can build on it", async () => {
    const t = await headTools();
    const made = await t.call("boros_create_cards", { cards: [idea("NEW-1")] });
    const id = /NEW-1 → (\S+?)[.,]?(?:\s|$)/.exec(made)?.[1];
    expect(id).toMatch(/^[A-Z]+-\d+$/);
    const updated = await t.call("boros_update_card", {
      card: id,
      reason: "clearer",
      changes: { title: "Renamed by the second tool" },
    });
    expect(updated).not.toMatch(/failed|rejected/i);
    expect(t.backend.cards.get(`app/${id}`)?.title).toBe("Renamed by the second tool");
  });

  it("returns a refused or failed action's reason in the turn", async () => {
    const t = await headTools();
    const result = await t.call("boros_cancel_card", { card: "APP-99", reason: "gone" });
    expect(result).toMatch(/APP-99/);
    expect(result).toMatch(/failed|not found|unknown|no such/i);
    expect(await t.call("boros_cancel_card", { reason: "no card" })).toMatch(/^Invalid input/);
    expect(t.db.all<{ state: string }>("SELECT state FROM head_actions").map((r) => r.state)).toEqual([
      "failed",
    ]);
  });

  it("says an action waits for the user, which resolves when they confirm", async () => {
    const t = await headTools();
    const result = await t.call("boros_adopt_items", { items: ["x@1.0.0"] });
    expect(result).toMatch(/waiting for the user/);
    const state = () => t.db.all<{ state: string }>("SELECT state FROM head_actions").map((r) => r.state);
    expect(state()).toEqual(["waiting"]);
    const [pending] = t.heart.listPendingActions();
    expect(pending?.action).toMatchObject({ action: "adopt_items" });
    await t.heart.approveAction(pending?.id ?? "").catch(() => undefined);
    expect(state()).not.toContain("waiting");
  });

  it("records a tool action in the undo log like a block action", async () => {
    const t = await headTools();
    const made = await t.call("boros_create_cards", { cards: [idea("NEW-1")] });
    const id = /NEW-1 → (\S+?)[.,]?(?:\s|$)/.exec(made)?.[1] ?? "";
    await t.call("boros_update_card", { card: id, reason: "clearer", changes: { title: "Again" } });
    expect(t.heart.undoLog.list("app").map((e) => [e.card, e.action])).toContainEqual([id, "update_card"]);
    expect(t.db.all<{ state: string }>("SELECT state FROM head_actions").map((r) => r.state)).toEqual([
      "done",
      "done",
    ]);
  });

  it("gives action tools to heads only", async () => {
    const t = await headTools();
    expect(t.tools.map((x) => x.name)).toEqual(
      expect.arrayContaining(["boros_run_command", "inspect_cards"]),
    );
    expect(t.tools.filter((x) => x.name.startsWith("boros_")).every((x) => x.readOnly === false)).toBe(true);
    const names = (kind: "judge" | "rescue" | "fang") =>
      t.heart.sessionTools("app", { id: "x", kind }).map((x) => x.name);
    for (const kind of ["judge", "rescue", "fang"] as const)
      expect(names(kind).some((n) => n.startsWith("boros_"))).toBe(false);
  });
});

/** A head whose model calls `calls` as tools in every turn before it answers, and answers with `reply`. */
function actingHead(calls: Array<{ tool: string; input: unknown }>, reply = "ok") {
  const env = setup({
    inspect: (opts) => (opts.level === "planner" ? calls : undefined),
    respond: (opts) =>
      opts.level === "planner"
        ? reply
        : opts.level === "investigator"
          ? approve
          : report("done", { lessons: [] }),
  });
  const head = env.heart.head("app");
  /** What each tool call of the head answered, in order. */
  const answers = (): string[] => env.fake.inspections.map((i) => i.output);
  const heartTurn = async (): Promise<void> => {
    const info = env.heart.sessions.get(head.id);
    if (!info) throw new Error("the head is gone");
    await env.heart.headTurn(info, "A detector woke you.", "heart", { round: 0 });
  };
  const eat = () => env.heart.economy.eatState("app");
  return { ...env, head, answers, heartTurn, eat };
}

const NOT_ASKED = /a head may bask app only when the user asks/;
const bask = { tool: "boros_run_command", input: { command: "bask" } };
const failing = { tool: "boros_cancel_card", input: { card: "APP-99", reason: "gone" } };
const block = (action: object): string => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

describe("whether the user asked, for a tool action", () => {
  it("runs a command called as a tool while the turn of the user's message streams", async () => {
    const t = actingHead([bask]);
    await t.heart.chat(t.head.id, "bask please");
    expect(t.answers()).toHaveLength(1);
    expect(t.answers()[0]).not.toMatch(NOT_ASKED);
    expect(t.eat()).toMatchObject({ state: "paused", reason: "bask" });
  });

  it("refuses a command called as a tool in a turn the heart started, also right after the user's turn", async () => {
    const t = actingHead([bask]);
    await t.heart.chat(t.head.id, "bask please");
    t.heart.economy.setEat("app", "idle", null);
    await t.heartTurn();
    expect(t.answers()).toHaveLength(2);
    expect(t.answers()[1]).toMatch(NOT_ASKED);
    expect(t.eat().state).toBe("idle");
  });

  it("runs the user's command called after a tool action that failed in the same turn", async () => {
    const t = actingHead([failing, bask]);
    await t.heart.chat(t.head.id, "cancel APP-99 and bask");
    const [failed, basked] = t.answers();
    expect(failed).toMatch(/APP-99/);
    // The failure's note is in the chat before the command runs.
    expect(
      t.heart.sessions.messages(t.head.id).some((m) => m.role === "system" && /APP-99/.test(m.text)),
    ).toBe(true);
    expect(basked).not.toMatch(NOT_ASKED);
    expect(t.eat()).toMatchObject({ state: "paused", reason: "bask" });
  });

  it("refuses the head's command called after a failed tool action in a turn the heart started", async () => {
    const t = actingHead([failing, bask]);
    const info = t.heart.sessions.get(t.head.id);
    expect(info).toBeDefined();
    await t.heartTurn();
    expect(t.answers()[1]).toMatch(NOT_ASKED);
    expect(t.eat().state).not.toBe("paused");
  });
});

describe("whether the user asked, for a block action", () => {
  const blocks = [
    block({ action: "cancel_card", card: "APP-99", reason: "gone" }),
    block({ action: "run_command", command: "bask" }),
  ].join("\n");
  const said = (t: ReturnType<typeof actingHead>, what: RegExp): boolean =>
    t.heart.sessions.messages(t.head.id).some((m) => m.role === "system" && what.test(m.text));

  it("runs the user's command written after a block that failed in the same message", async () => {
    const t = actingHead([], blocks);
    await t.heart.chat(t.head.id, "cancel APP-99 and bask");
    await t.heart.idle();
    expect(said(t, /cancel_card failed: .*APP-99/)).toBe(true);
    expect(said(t, NOT_ASKED)).toBe(false);
    expect(t.eat()).toMatchObject({ state: "paused", reason: "bask" });
  });

  it("refuses the head's command written after a failed block in a turn the heart started", async () => {
    const t = actingHead([], blocks);
    await t.heartTurn();
    await t.heart.idle();
    expect(said(t, /cancel_card failed: .*APP-99/)).toBe(true);
    expect(said(t, NOT_ASKED)).toBe(true);
    expect(t.eat().state).not.toBe("paused");
  });

  it("keeps the answer with the batch, so a restart's recovery runs the user's command after a failed action", async () => {
    const t = actingHead([], "ok");
    await t.heart.chat(t.head.id, "cancel APP-99 and bask");
    // The batch as the user's turn left it when the heart went down, and a heart turn's message after it in the chat.
    const id = t.heart.openBatch(
      "app",
      t.head.id,
      [
        { action: { action: "cancel_card", card: "APP-99", reason: "gone" } },
        { action: { action: "run_command", command: "bask", offer: false } },
      ],
      false,
      t.heart.userAskedIn(t.head.id),
    );
    t.heart.liveBatches.delete(id);
    t.heart.sessionMessage("app", t.head.id, "boros restarted.");
    await t.heart.resumeBatch(id);
    expect(said(t, NOT_ASKED)).toBe(false);
    expect(t.eat()).toMatchObject({ state: "paused", reason: "bask" });
  });
});
