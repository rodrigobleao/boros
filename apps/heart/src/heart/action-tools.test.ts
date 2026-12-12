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

describe("whether the user asked, for a tool action", () => {
  it("runs bask in a turn of the user's message and refuses it in a turn the heart started", async () => {
    const t = await headTools();
    // The head's tool call happens while its turn streams: the tool message precedes the reply.
    const info = t.heart.sessions.get(t.head.id);
    expect(info).toBeDefined();
    expect(await t.call("boros_run_command", { command: "bask" })).not.toMatch(/only when the user asks/);
    if (info) await t.heart.headTurn(info, "A detector woke you.", "heart", { round: 0 });
    expect(await t.call("boros_run_command", { command: "bask" })).toMatch(/only when the user asks/);
  });
});
